#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
BUCKET="${PROJECT_ID}-maestro"
RUN_ID="${RUN_ID:-briscola_r2}"
GCS_BASE="gs://${BUCKET}/runs/${RUN_ID}"

gcloud config set project "$PROJECT_ID" >/dev/null 2>&1 || true

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# Gather VM info & GCS artifacts in parallel for snappy Cloud Shell UX
gcloud compute instances list --project="$PROJECT_ID" \
  --filter='name=maestro-briscola' \
  --format='json' > "${TMP_DIR}/vm.json" 2>/dev/null || echo '[]' > "${TMP_DIR}/vm.json"

gcloud storage cat "${GCS_BASE}/PIPELINE_DONE_briscola" > "${TMP_DIR}/done.txt" 2>/dev/null || true
gcloud storage ls "${GCS_BASE}/checkpoints/briscola/candidates/" > "${TMP_DIR}/candidates.txt" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/briscola/train.log" > "${TMP_DIR}/train.log" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/briscola/eval.log" > "${TMP_DIR}/eval.log" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/briscola/eval/report.json" > "${TMP_DIR}/eval_report.json" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/tuning/briscola.log" > "${TMP_DIR}/tune.log" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/tuning/briscola_tune.json" > "${TMP_DIR}/tune_report.json" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/calibration/briscola.log" > "${TMP_DIR}/cal.log" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/checkpoints/calibration/briscola_calibration.json" > "${TMP_DIR}/cal_report.json" 2>/dev/null || true
gcloud storage cat "${GCS_BASE}/logs/maestro_briscola.log" > "${TMP_DIR}/vm.log" 2>/dev/null || true

python3 - "$TMP_DIR" "$RUN_ID" "$GCS_BASE" <<'PY'
from __future__ import annotations

import json
import math
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

try:
    from zoneinfo import ZoneInfo
    IT_TZ = ZoneInfo("Europe/Rome")
except Exception:
    IT_TZ = None

tmp_dir = Path(sys.argv[1])
run_id = sys.argv[2]
gcs_base = sys.argv[3]

USE_COLOR = sys.stdout.isatty()
C_RESET = "\033[0m" if USE_COLOR else ""
C_BOLD = "\033[1m" if USE_COLOR else ""
C_DIM = "\033[2m" if USE_COLOR else ""
C_GREEN = "\033[32m" if USE_COLOR else ""
C_YELLOW = "\033[33m" if USE_COLOR else ""
C_RED = "\033[31m" if USE_COLOR else ""
C_CYAN = "\033[36m" if USE_COLOR else ""


def read_text(name: str) -> str:
    p = tmp_dir / name
    return p.read_text(encoding="utf-8", errors="replace") if p.exists() else ""


def read_json(name: str) -> Any:
    txt = read_text(name).strip()
    if not txt:
        return None
    try:
        return json.loads(txt)
    except Exception:
        return None


def bar(pct: float, width: int = 20) -> str:
    p = max(0.0, min(100.0, pct))
    filled = int(round((p / 100.0) * width))
    return "[" + ("█" * filled) + ("░" * (width - filled)) + "]"


def score_bar(pw: float) -> str:
    # Center 0.50 -> "······|······" (6 left, 6 right, each half-cell ~ 1.5%)
    delta = (pw - 0.50) * 100.0
    units = int(round(abs(delta) / 1.5))
    units = min(12, units)
    full = units // 2
    half = units % 2
    if delta >= 0:
        right = ("█" * full) + ("▌" if half else "")
        right = right.ljust(6, "·")[:6]
        return f"······|{right}"
    else:
        left = ("▐" if half else "") + ("█" * full)
        left = left.rjust(6, "·")[-6:]
        return f"{left}|······"


def fmt_eur(v: float) -> str:
    return f"{v:.2f}".replace(".", ",") + " €"


def fmt_dur(sec: float) -> str:
    s = max(0, int(sec))
    h, rem = divmod(s, 3600)
    m, sec_r = divmod(rem, 60)
    if h > 0:
        return f"{h}h {m:02d}m"
    if m > 0:
        return f"{m}m {sec_r:02d}s"
    return f"{sec_r}s"


def fmt_it_time(dt: datetime) -> str:
    if IT_TZ is not None:
        return dt.astimezone(IT_TZ).strftime("%H:%M IT")
    return dt.strftime("%H:%M UTC")


def pw_to_delta_elo(pw: float) -> float:
    clamped = max(0.125, min(0.875, pw))
    p_adj = (clamped - 0.12) / 0.76
    return 800.0 * math.log10(p_adj / (1.0 - p_adj))


now_utc = datetime.now(timezone.utc)
vm_list = read_json("vm.json") or []
done_ts = read_text("done.txt").strip()
train_log = read_text("train.log")
eval_log = read_text("eval.log")
tune_log = read_text("tune.log")
cal_log = read_text("cal.log")
vm_log = read_text("vm.log")
eval_rep = read_json("eval_report.json")
tune_rep = read_json("tune_report.json")
cal_rep = read_json("cal_report.json")

cands = [
    Path(line.strip()).name
    for line in read_text("candidates.txt").splitlines()
    if line.strip().endswith(".json")
]

# Parse train.log
total_gens = 10
total_epochs = 14
hdr_m = re.search(r"\[Briscola v4\].*?gens=(\d+).*?epochs=(\d+)", train_log)
if hdr_m:
    total_gens = int(hdr_m.group(1))
    total_epochs = int(hdr_m.group(2))

play_gens: Dict[int, Dict[str, Any]] = {}
auct_gens: Dict[int, Dict[str, Any]] = {}
init_play: Optional[Dict[str, float]] = None
init_auct: Optional[Dict[str, float]] = None

cur_phase = ""
cur_gen = 0
cur_ep = 0
cur_lr = ""
swa_done = "swa.json" in cands
train_done = "[Briscola v4] Training pipeline complete!" in train_log

for line in train_log.splitlines():
    m = re.match(r"=== Briscola v4 (PLAY|AUCTION) Generation (\d+)/(\d+)", line)
    if m:
        cur_phase = m.group(1)
        cur_gen = int(m.group(2))
        total_gens = int(m.group(3))
        cur_ep = 0
        if cur_phase == "PLAY":
            play_gens.setdefault(cur_gen, {"status": "dati"})
        else:
            auct_gens.setdefault(cur_gen, {"status": "dati"})
        continue

    m = re.search(r"Play data ready in ([0-9.]+)s", line)
    if m and cur_gen > 0:
        play_gens.setdefault(cur_gen, {})["dataSec"] = float(m.group(1))
        play_gens[cur_gen]["status"] = "epoche"
        continue

    m = re.search(r"Empirical rollout-vs-Maestro bias across \d+ real hands:\s*([+-]?[0-9.]+)", line)
    if m and cur_gen > 0:
        play_gens.setdefault(cur_gen, {})["bias"] = float(m.group(1))
        continue

    m = re.search(r"\[Init\] groups=\d+ train / \d+ val \| valLoss=([0-9.]+) top1=([0-9.]+)% regret=([0-9.]+)", line)
    if m and cur_gen == 1 and init_play is None:
        init_play = {"loss": float(m.group(1)), "top1": float(m.group(2)), "regret": float(m.group(3))}
        continue

    m = re.search(r"Epoch (\d+)/(\d+) \(lr=([^)]+)\) \| valLoss=([0-9.]+) top1=([0-9.]+)% regret=([0-9.]+)", line)
    if m and cur_phase == "PLAY" and cur_gen > 0:
        cur_ep = int(m.group(1))
        total_epochs = int(m.group(2))
        cur_lr = m.group(3)
        d = play_gens.setdefault(cur_gen, {})
        d["ep"] = cur_ep
        d["loss"] = float(m.group(4))
        d["top1"] = float(m.group(5))
        d["regret"] = float(m.group(6))
        continue

    m = re.search(r"Play training Gen (\d+) completed in ([0-9.]+)s", line)
    if m:
        g = int(m.group(1))
        play_gens.setdefault(g, {})["trainSec"] = float(m.group(2))
        play_gens[g]["done"] = True
        continue

    m = re.search(r"Auction data ready in ([0-9.]+)s", line)
    if m and cur_gen > 0:
        auct_gens.setdefault(cur_gen, {})["dataSec"] = float(m.group(1))
        auct_gens[cur_gen]["status"] = "epoche"
        continue

    m = re.search(r"\[scalar\] Epoch 0/(\d+) \| valLoss=([0-9.]+) mae=([0-9.]+)", line)
    if m and cur_gen == 1 and init_auct is None:
        init_auct = {"loss": float(m.group(2)), "mae": float(m.group(3))}
        continue

    m = re.search(r"\[scalar\] Epoch (\d+)/(\d+) \(lr=([^)]+)\) \| valLoss=([0-9.]+) mae=([0-9.]+)", line)
    if m and cur_phase == "AUCTION" and cur_gen > 0:
        cur_ep = int(m.group(1))
        cur_lr = m.group(3)
        d = auct_gens.setdefault(cur_gen, {})
        d["ep"] = cur_ep
        d["loss"] = float(m.group(4))
        d["mae"] = float(m.group(5))
        continue

    m = re.search(r"Auction training Gen (\d+) completed in ([0-9.]+)s", line)
    if m:
        g = int(m.group(1))
        auct_gens.setdefault(g, {})["trainSec"] = float(m.group(2))
        auct_gens[g]["done"] = True
        continue

# Parse live eval.log / tune.log / cal.log if reports not finalized yet
live_base_elo: Optional[int] = None
live_base_pw: Optional[float] = None
live_base_ci: Optional[float] = None
live_screen: List[Dict[str, Any]] = []
live_final: List[Dict[str, Any]] = []
for line in eval_log.splitlines():
    m = re.search(r"Baseline vs Avanzato: pw=([0-9.]+)% ±([0-9.]+)% \| ELO=(-?\d+)", line)
    if m:
        live_base_pw = float(m.group(1)) / 100.0
        live_base_ci = float(m.group(2)) / 100.0
        live_base_elo = int(m.group(3))
    m = re.search(r"\[Screen\] (\S+): pw=([0-9.]+)% ±([0-9.]+)% \(([+-]?\d+) vs base\) \| auct=([0-9.]+)% \(avg ([0-9.]+)\)", line)
    if m:
        live_screen.append({
            "name": m.group(1),
            "pw": float(m.group(2)) / 100.0,
            "ci95": float(m.group(3)) / 100.0,
            "deltaElo": int(m.group(4)),
            "auctWinPct": float(m.group(5)),
            "avgBid": float(m.group(6)),
        })
    m = re.search(r"\[Final\] (\S+): vsBase=([0-9.]+)% ±([0-9.]+)% \| vsAvz=([0-9.]+)% \(ELO (-?\d+)\) \| workerLat=([0-9.]+)/([0-9.]+)ms", line)
    if m:
        live_final.append({
            "name": m.group(1),
            "vsBasePw": float(m.group(2)) / 100.0,
            "vsBaseCi": float(m.group(3)) / 100.0,
            "vsAvzPw": float(m.group(4)) / 100.0,
            "elo": int(m.group(5)),
            "latAvg": float(m.group(6)),
            "latP95": float(m.group(7)),
        })

live_tune_rows = re.findall(r"\[Tune\] (\S+): pw=([0-9.]+)% ±([0-9.]+)% \(([+-]?\d+) vs base\)", tune_log)

# Compute overall progress: Training 40% | Eval 25% | Tune 15% | Calibrate 20%
completed_gens = sum(1 for g in range(1, total_gens + 1) if auct_gens.get(g, {}).get("done"))
if train_done:
    train_pct = 100.0
else:
    frac = completed_gens
    if cur_gen > completed_gens:
        if cur_phase == "PLAY":
            frac += 0.35 + (0.20 * cur_ep / max(1, total_epochs))
        elif cur_phase == "AUCTION":
            frac += 0.65 + (0.30 * cur_ep / max(1, total_epochs))
    train_pct = min(99.5, (frac / max(1, total_gens)) * 100.0)

eval_done = eval_rep is not None
tune_done = tune_rep is not None
cal_done = cal_rep is not None

eval_pct = 100.0 if eval_done else min(95.0, (len(live_screen) + len(live_final) * 2.5) / (total_gens + 9.0) * 100.0) if eval_log else 0.0
tune_pct = 100.0 if tune_done else min(95.0, (len(live_tune_rows) / 9.0) * 100.0) if tune_log else 0.0
cal_pct = 100.0 if cal_done else (40.0 if "Ladder Raw" in cal_log else (15.0 if cal_log else 0.0))

if done_ts:
    pipe_pct = 100.0
    pipe_stage = "Completata"
elif cal_done:
    pipe_pct = 98.0
    pipe_stage = "Sincronizzazione finale"
elif cal_log:
    pipe_pct = 80.0 + 0.20 * cal_pct
    pipe_stage = "Calibrazione ELO & Personalità"
elif tune_log:
    pipe_pct = 65.0 + 0.15 * tune_pct
    pipe_stage = f"Tuning iperparametri ({len(live_tune_rows)}/9 preset)"
elif eval_log:
    pipe_pct = 40.0 + 0.25 * eval_pct
    if live_final:
        pipe_stage = f"Evaluation finale ({len(live_final)} finalisti)"
    elif live_screen:
        pipe_stage = f"Evaluation screening ({len(live_screen)}/{total_gens + 1} candidati)"
    else:
        pipe_stage = "Evaluation baseline vs Avanzato"
elif train_log:
    pipe_pct = 0.40 * train_pct
    pipe_stage = "Training RL PyTorch"
else:
    pipe_pct = 2.0
    pipe_stage = "Setup VM (dipendenze & PyTorch)"

# Header
print("──────────────────────────────────────────────────────────────")
print(f"  {C_BOLD}BISCAHUB BRISCOLA A 5 MAESTRO · STATO PIPELINE ({fmt_it_time(now_utc)}){C_RESET}")
print("──────────────────────────────────────────────────────────────")

if vm_list:
    vm = vm_list[0]
    status = vm.get("status", "UNKNOWN")
    machine = Path(vm.get("machineType", "")).name or "c2d-highcpu-32"
    zone = Path(vm.get("zone", "")).name or "us-central1-a"
    rate = 0.54 if "32" in machine else 0.27 if "16" in machine else 0.14
    created_s = vm.get("creationTimestamp", "")
    uptime_s = "?"
    cost_s = "?"
    try:
        ts = datetime.fromisoformat(created_s.replace("Z", "+00:00"))
        secs = max(0.0, (now_utc - ts).total_seconds())
        uptime_s = fmt_dur(secs)
        cost_s = fmt_eur((secs / 3600.0) * rate)
    except Exception:
        pass
    print(f"VM:        {C_GREEN}{status}{C_RESET} ({machine} Spot, {zone}) · run {run_id}")
    print(f"Uptime:    {uptime_s} / max 36h   |   Costo finora: ~{cost_s} ({fmt_eur(rate).replace(' €', ' €/h')})")
elif done_ts:
    print(f"VM:        {C_CYAN}chiusa (auto-eliminata){C_RESET} · PIPELINE_DONE_briscola ({done_ts})")
else:
    print(f"VM:        {C_YELLOW}NON ATTIVA{C_RESET} (nessuna istanza maestro-briscola · run {run_id})")

print("")
print(f"PIPELINE   {bar(pipe_pct)}  {pipe_pct:5.1f}%  · {pipe_stage}")
print("")

# Training section
if train_done:
    tr_label = f"completato ({total_gens}/{total_gens} gen" + (" + SWA)" if swa_done else ")")
elif cur_gen > 0:
    tr_label = f"Gen {cur_gen}/{total_gens} · {cur_phase} · Ep {cur_ep}/{total_epochs}" + (f" (lr {cur_lr})" if cur_lr else "")
else:
    tr_label = "avvio in corso..."

print(f"BRISCOLA   {bar(train_pct)}  {train_pct:5.1f}%  · {tr_label}")

if play_gens:
    print("           Storico PLAY (gen-per-gen):")
    if init_play:
        print(f"             Inizio  : top1 {init_play['top1']:4.1f}%           | regret {init_play['regret']:.3f}            | loss {init_play['loss']:.4f}")
    prev_p = init_play
    for g in sorted(play_gens.keys()):
        d = play_gens[g]
        if "top1" not in d:
            print(f"             Gen {g:2d}  : generazione dati self-play...")
            continue
        dt1 = d["top1"] - prev_p["top1"] if prev_p else 0.0
        dr = d["regret"] - prev_p["regret"] if prev_p else 0.0
        dl = d["loss"] - prev_p["loss"] if prev_p else 0.0
        tag = f"[{fmt_dur((d.get('dataSec', 0) + d.get('trainSec', 0)))}]" if d.get("done") else f"[Ep {d.get('ep', 0)}/{total_epochs}]"
        print(
            f"             Gen {g:2d}  : top1 {d['top1']:4.1f}% ({dt1:+5.1f})   "
            f"| regret {d['regret']:.3f} ({dr:+.3f})   "
            f"| loss {d['loss']:.4f} ({dl:+.4f})   {tag}"
        )
        prev_p = d

if auct_gens:
    print("           Storico AUCTION (gen-per-gen):")
    if init_auct:
        print(f"             Inizio  : mae  {init_auct['mae']:5.2f} pt        | loss {init_auct['loss']:.4f}")
    prev_a = init_auct
    for g in sorted(auct_gens.keys()):
        d = auct_gens[g]
        if "mae" not in d:
            print(f"             Gen {g:2d}  : generazione dati asta...")
            continue
        dm = d["mae"] - prev_a["mae"] if prev_a else 0.0
        dl = d["loss"] - prev_a["loss"] if prev_a else 0.0
        bias_s = f" | bias {play_gens.get(g, {}).get('bias', 0):+.2f}pt" if "bias" in play_gens.get(g, {}) else ""
        tag = f"[{fmt_dur((d.get('dataSec', 0) + d.get('trainSec', 0)))}]" if d.get("done") else f"[Ep {d.get('ep', 0)}/{total_epochs}]"
        print(
            f"             Gen {g:2d}  : mae  {d['mae']:5.2f} pt ({dm:+5.2f}) "
            f"| loss {d['loss']:.4f} ({dl:+.4f}){bias_s}   {tag}"
        )
        prev_a = d

# Evaluation section (from final JSON if present, else live eval.log)
if eval_rep:
    b = eval_rep["baselineVsAvanzato"]
    b_elo = b["elo"]
    print(f"           vs Maestro base (ELO grezzo {b_elo} ±{round(b['ci95'] * 1850)} vs Avanzato=2000, pw {b['pw']*100:.1f}%):")
    finals_by_name = {f["name"]: f for f in eval_rep.get("finals", [])}
    for s in eval_rep.get("screening", []):
        name = s["name"]
        f_row = finals_by_name.get(name)
        if f_row:
            vsb = f_row["vsBaseline"]
            pw = vsb["pw"]
            ci = vsb["ci95"]
            d_elo = round(vsb["deltaElo"])
            elo_abs = f_row["elo"]
            tag = f"[eval finale · ELO {elo_abs}]"
        else:
            pw = s["pw"]
            ci = s["ci95"]
            d_elo = round(s["deltaElo"])
            elo_abs = b_elo + d_elo
            tag = "[eval screen]"
        col = C_GREEN if d_elo >= 10 else (C_RED if d_elo <= -10 else "")
        print(
            f"             {name:6s}: {score_bar(pw)} {col}{pw*100:4.1f}% (±{ci*100:3.1f}%)  "
            f"~{elo_abs} ELO ({d_elo:+d} vs base){C_RESET}   {tag}"
        )
    best = eval_rep.get("bestCandidate")
    if best:
        wl = best["workerLatency"]
        lat_ok = wl["avg"] <= 11.0 and wl["p95"] <= 25.0
        lat_col = C_GREEN if lat_ok else C_RED
        lat_tag = "OK" if lat_ok else "FUORI LIMITE"
        print(f"             Migliore: {C_BOLD}{best['name']}{C_RESET} (vs base {best['vsBaselinePw']*100:.1f}% ±{best['vsBaselineCi95']*100:.1f}%, {best['vsBaselineDeltaElo']:+d} ELO, ELO grezzo {best['elo']})")
        print(f"             Tempi Worker: {lat_col}{lat_tag}{C_RESET} (media {wl['avg']:.1f} ms, p95 {wl['p95']:.1f} ms | limite: 11 / 25 ms)")
elif live_base_elo is not None:
    print(f"           vs Maestro base (ELO grezzo {live_base_elo} vs Avanzato=2000, pw {live_base_pw*100:.1f}% ±{live_base_ci*100:.1f}%):")
    fin_map = {x["name"]: x for x in live_final}
    for s in live_screen:
        name = s["name"]
        f_row = fin_map.get(name)
        if f_row:
            pw, ci = f_row["vsBasePw"], f_row["vsBaseCi"]
            d_elo = round(pw_to_delta_elo(pw))
            elo_abs = f_row["elo"]
            tag = f"[finale · ELO {elo_abs} · {f_row['latAvg']:.1f}/{f_row['latP95']:.1f}ms]"
        else:
            pw, ci, d_elo = s["pw"], s["ci95"], s["deltaElo"]
            elo_abs = live_base_elo + d_elo
            tag = f"[screen · auctOK {s['auctWinPct']:.0f}% avg {s['avgBid']:.1f}]"
        print(f"             {name:6s}: {score_bar(pw)} {pw*100:4.1f}% (±{ci*100:3.1f}%)  ~{elo_abs} ELO ({d_elo:+d} vs base)  {tag}")

# Next phases summary
print("")
print("FASI SUCCESSIVE")
if eval_rep and eval_rep.get("bestCandidate"):
    bc = eval_rep["bestCandidate"]
    print(f"  Evaluation:   {C_GREEN}OK{C_RESET} (campione {bc['name']}: vs base {bc['vsBaselinePw']*100:.1f}% ±{bc['vsBaselineCi95']*100:.1f}% | ELO grezzo {bc['elo']})")
elif eval_log:
    print(f"  Evaluation:   {C_YELLOW}IN CORSO{C_RESET} (screen {len(live_screen)}/{total_gens + 1}, finali {len(live_final)})")
else:
    print("  Evaluation:   in attesa (~10m)")

if tune_rep and tune_rep.get("bestPreset"):
    bp = tune_rep["bestPreset"]
    print(f"  Tuning:       {C_GREEN}OK{C_RESET} (miglior preset {bp['name']}: vs base {bp['pw']*100:.1f}% ±{bp['ci95']*100:.1f}%, {bp['deltaElo']:+d} ELO | Worker {bp['workerLatency']['avg']:.1f}/{bp['workerLatency']['p95']:.1f} ms)")
elif tune_log:
    print(f"  Tuning:       {C_YELLOW}IN CORSO{C_RESET} ({len(live_tune_rows)}/9 preset testati)")
else:
    print("  Tuning:       in attesa (~8m)")

if cal_rep:
    raw = cal_rep["ladderRawAvz2000"]
    anc = cal_rep["ladderAnchoredMaestro2400"]
    print(f"  Calibrazione: {C_GREEN}OK{C_RESET} (grezzi P {raw['principiante']} | I {raw['intermedio']} | A 2000 | M-base {raw['maestroBaseline']} | M-champ {raw['maestroChampion']})")
elif cal_log:
    print(f"  Calibrazione: {C_YELLOW}IN CORSO{C_RESET}")
else:
    print("  Calibrazione: in attesa (~10m)")

# Final Verdict
if cal_rep:
    print("")
    print("VERDETTO FINALE")
    raw = cal_rep["ladderRawAvz2000"]
    anc = cal_rep["ladderAnchoredMaestro2400"]
    ch = cal_rep["champion"]
    print(
        f"  Briscola a 5 · Campione {C_BOLD}{ch['name']}{C_RESET} | "
        f"ELO grezzo: Base {raw['maestroBaseline']} → Campione {raw['maestroChampion']} (vs Avanzato=2000)"
    )
    print(
        f"  Scala ancorata (Maestro=2400): "
        f"Principiante {anc['principiante']} (target 1000) | "
        f"Intermedio {anc['intermedio']} (target 1500) | "
        f"Avanzato {anc['avanzato']} (target 2000) | Maestro 2400"
    )
    m_pers = [p for p in cal_rep.get("personalities", []) if p.get("tier") == "maestro"]
    if m_pers:
        print("  Personalità su Maestro:")
        for p in m_pers:
            mm = p["metrics"]
            print(
                f"    - {p['botName']:12s} ({p['personalityId']:13s}): "
                f"ΔELO {p['eloDelta']:+4d} | pw {p['pw']*100:4.1f}% | "
                f"aste {mm['auctSharePct']:4.1f}% (OK {mm['auctWinPct']:4.1f}%, avg {mm['avgBid']:4.1f}) | "
                f"solo {mm['soloPct']:3.1f}% | rev {mm['revealPct']:4.1f}%"
            )

print("")
if done_ts:
    print(f"{C_GREEN}PIPELINE COMPLETATA!{C_RESET} Per condividere i risultati esegui:")
    print(f"  RUN_ID={run_id} bash scripts/cloud/shareResults.sh")
elif not vm_list:
    print(f"{C_YELLOW}ATTENZIONE: VM assente prima del completamento.{C_RESET}")
    if vm_log:
        err_lines = [l for l in vm_log.splitlines() if "ERRORE" in l or "FALLITO" in l or "Error:" in l][-5:]
        for el in err_lines:
            print(f"  {C_RED}{el}{C_RESET}")
    print("Per riprendere dai checkpoint su GCS:")
    print(f"  GAMES=briscola RUN_ID={run_id} DUAL_VM=0 bash scripts/cloud/launchMaestroVm.sh")
PY
