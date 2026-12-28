#!/usr/bin/env python3
"""Renderer compatto e in italiano per scripts/cloud/maestroStatus.sh.

Usa solo stdlib Python 3.8+ e legge i file raccolti in data_dir senza dipendenze
esterne. Tutti i file di input sono opzionali.
"""

from __future__ import annotations

import json
import math
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

try:
    from zoneinfo import ZoneInfo
except Exception:
    ZoneInfo = None  # type: ignore

HOURLY_RATE_EUR_BY_MACHINE = {
    "c2d-highcpu-56": 0.95,
    "c2d-highcpu-32": 0.54,
    "c2d-highcpu-16": 0.27,
    "c2d-highcpu-8": 0.14,
    "c2d-standard-32": 0.72,
    "c2d-standard-16": 0.36,
    "n2-highcpu-32": 0.58,
    "n2-standard-32": 0.78,
    "c3-highcpu-22": 0.48,
}
DEFAULT_HOURLY_RATE_EUR = 0.54

GAME_LABELS = {
    "tressette": "Tressette",
    "bisca": "Bisca",
}

OFFICIAL_PREVM_BASELINE = {
    "tressette": {"elo": 2078, "score": 0.54233, "ci95": 0.01956, "boards": 250},
    "bisca": {"elo": 2174, "score": 0.59317, "ci95": 0.01445, "boards": 500},
}

DEFAULT_GENS = 10
DEFAULT_EVAL_SEC = {
    "cloud": {"tressette": 1200.0, "bisca": 480.0},
    "smoke": {"tressette": 30.0, "bisca": 20.0},
}
DEFAULT_TUNING_SEC = {
    "cloud": {"tressette": 900.0, "bisca": 600.0},
    "smoke": {"tressette": 20.0, "bisca": 15.0},
}
DEFAULT_CALIB_SEC = {
    "cloud": {"tressette": 600.0, "bisca": 480.0},
    "smoke": {"tressette": 20.0, "bisca": 15.0},
}
DEFAULT_DATA_G1_SEC = {"tressette": 1120.0, "bisca_play": 500.0, "bisca_bid": 1360.0}
DEFAULT_DATA_GN_SEC = {"tressette": 2120.0, "bisca_play": 3190.0, "bisca_bid": 2420.0}

MILESTONE_PATTERNS = [
    r"Avvio Maestro VM",
    r"Ripristino checkpoint",
    r"Nessun checkpoint precedente",
    r"Avvio training ",
    r"Training .+ completato",
    r"Training .+ FALLITO",
    r"Avvio evaluation ",
    r"Evaluation .+ completata",
    r"Avvio calibrazione ",
    r"Calibrazione .+ completata",
    r"Sincronizzazione finale",
    r"PIPELINE COMPLETATA",
    r"ERRORE FATALE",
    r"Auto-eliminazione",
]
MILESTONE_RE = re.compile("|".join(MILESTONE_PATTERNS))
TS_BRACKET_RE = re.compile(r"\[(\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)\]")

HEADER_TRESSETTE_RE = re.compile(
    r"\[Tressette v[24]\]\s+profile=(\S+)(?:\s+arch=(\S+)|\s+trainer=(\S+))\s+workers=(\d+)\s+shards=(\d+)\s+worlds=(\d+)\s+gens=(\d+)(?:.*?epochs=(\d+))?"
)
HEADER_BISCA_RE = re.compile(
    r"\[Bisca v[24]\]\s+profile=(\S+)(?:\s+arch=(\S+)|\s+trainer=(\S+))\s+workers=(\d+)\s+shards=(\d+)\s+worlds=(\d+)\s+gens=(\d+)(?:.*?epochs=(\d+))?"
)
TRESSETTE_GEN_RE = re.compile(
    r"=== Tressette (?:RL|v4) Generation (\d+)/(\d+) \((\d+) hands,"
)
BISCA_GEN_RE = re.compile(
    r"=== Bisca (?:v4 )?(PLAY|BID)(?: RL)? Generation (\d+)/(\d+) \((\d+) rounds,"
)
SKIP_SHARDS_RE = re.compile(r"Skipping (\d+)/(\d+) already completed")
TRESSETTE_DATA_RE = re.compile(
    r"Data (?:generated|ready) in ([0-9.]+)s(?::\s+(\d+) new groups \((\d+) pairs\)\s+\+\s+(\d+) replay\s+=\s+(\d+) groups \((\d+) pairs\))?"
)
BISCA_DATA_RE = re.compile(
    r"(Play|Bid)(?: \+ WVal)? data(?: ready)? in ([0-9.]+)s(?::\s+(\d+) new groups \((\d+) pairs\)\s+\+\s+(\d+) replay\s+=\s+(\d+) groups \((\d+) pairs\))?"
)
INIT_RE = re.compile(
    r"\[Init\]\s+groups=(\d+) train / (\d+) val \| valLoss=([0-9.]+)\s+top1=([0-9.]+)%\s+regret=([0-9.]+)"
)
EPOCH_RE = re.compile(
    r"Epoch (\d+)/(\d+) \(lr=([^)]+)\) \| valLoss=([0-9.]+)\s+top1=([0-9.]+)%\s+regret=([0-9.]+)"
)
TRESSETTE_DONE_GEN_RE = re.compile(r"Training Gen (\d+) completed in ([0-9.]+)s")
BISCA_DONE_GEN_RE = re.compile(r"(Play|Bid) training Gen (\d+) completed in ([0-9.]+)s")
COMPLETED_ALL_RE = re.compile(r"Completed (\d+)/(\d+) generations")
ALREADY_DONE_RE = re.compile(r"Training già completo \((\d+)/(\d+) gen")

EVAL_SCREEN_HDR_RE = re.compile(r"Screening (\d+) candidates")
EVAL_SCREEN_ROW_RE = re.compile(r"\[screen gen(\d+)\]\s+h2h4p=([0-9.]+)\s*±\s*([0-9.]+)")
EVAL_PROD_ROW_RE = re.compile(r"\[prod\]\s+vsAvanzato4p=([0-9.]+)\s*±\s*([0-9.]+)\s+ELO=(-?\d+)")
EVAL_FULL_HDR_RE = re.compile(r"Full eval gen(\d+)")
EVAL_FULL_ROW_RE = re.compile(
    r"\[gen(\d+)\]\s+h2h4p=([0-9.]+)±([0-9.]+)\s*\|\s*h2h6p=([0-9.]+)±([0-9.]+)\s*\|\s*ELO=(-?\d+)"
)

CALIB_HDR_RE = re.compile(r"profile=(\S+)\s+workers=\d+\s+candidate=(\S+)\s+ladder4p=(\d+)\s+ladder6p=(\d+)\s+persBoards=(\d+)")
CALIB_LADDER_RE = re.compile(r"\[ladder\]\s+([^:]+):\s+pw=([0-9.]+)")
CALIB_PERS_RE = re.compile(r"^\s+\[(principiante|intermedio|difficile)\]\s+(\S+)\s+\(([^)]+)\):")


ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


class Palette:
    def __init__(self, enabled: bool) -> None:
        self.enabled = enabled

    def _wrap(self, code: str, text: str) -> str:
        if not self.enabled or not text:
            return text
        return f"\x1b[{code}m{text}\x1b[0m"

    def green(self, text: str) -> str:
        return self._wrap("32", text)

    def red(self, text: str) -> str:
        return self._wrap("31", text)

    def yellow(self, text: str) -> str:
        return self._wrap("33", text)

    def cyan(self, text: str) -> str:
        return self._wrap("36", text)

    def bold(self, text: str) -> str:
        return self._wrap("1", text)

    def dim(self, text: str) -> str:
        return self._wrap("2", text)

    def bold_green(self, text: str) -> str:
        return self._wrap("1;32", text)

    def bold_red(self, text: str) -> str:
        return self._wrap("1;31", text)

    def bold_yellow(self, text: str) -> str:
        return self._wrap("1;33", text)

    def bold_cyan(self, text: str) -> str:
        return self._wrap("1;36", text)


def visible_len(text: str) -> int:
    return len(ANSI_RE.sub("", text))


def pad_visible(text: str, width: int) -> str:
    extra = width - visible_len(text)
    if extra <= 0:
        return text
    return text + (" " * extra)


def can_utf8_bars() -> bool:
    enc = getattr(sys.stdout, "encoding", None) or ""
    return "utf" in enc.lower()


def progress_bar(pct: float, width: int = 20, pal: Optional[Palette] = None, color_fn: Optional[Any] = None) -> str:
    clamped = max(0.0, min(100.0, pct))
    filled = int(round((clamped / 100.0) * width))
    if can_utf8_bars():
        full_part = "█" * filled
        empty_part = "░" * (width - filled)
    else:
        full_part = "#" * filled
        empty_part = "." * (width - filled)
    if pal and pal.enabled:
        full_part = color_fn(full_part) if color_fn is not None else pal.cyan(full_part)
    return full_part + empty_part


def diverging_bar(score: float, pal: Palette, half_width: int = 6) -> str:
    """Mini-grafico orizzontale centrato sul 50% (vecchio Maestro = '|')."""
    utf8 = can_utf8_bars()
    step = 0.02  # 6 cells -> ±12% (38% .. 62%)
    diff = score - 0.50
    clamped_cells = min(float(half_width), abs(diff) / step)
    full_cells = int(clamped_cells)
    has_half = (clamped_cells - full_cells) >= 0.35

    fill_ch = "█" if utf8 else "#"
    empty_ch = "·" if utf8 else "."

    if diff >= 0:
        left_raw = empty_ch * half_width
        right_fill = fill_ch * full_cells + (("▌" if utf8 else "#") if (has_half and full_cells < half_width) else "")
        right_empty = empty_ch * max(0, half_width - len(right_fill))
        if pal.enabled:
            return left_raw + "|" + pal.green(right_fill) + right_empty
        return left_raw + "|" + right_fill + right_empty
    else:
        left_fill = (("▐" if utf8 else "#") if (has_half and full_cells < half_width) else "") + fill_ch * full_cells
        left_empty = empty_ch * max(0, half_width - len(left_fill))
        right_raw = empty_ch * half_width
        if pal.enabled:
            return left_empty + pal.red(left_fill) + "|" + right_raw
        return left_empty + left_fill + "|" + right_raw


def _fmt_ms_val(val: float) -> str:
    return f"{val:.2f}" if val < 1.0 else f"{val:.1f}"


def evaluate_server_latency(latencies: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Valuta i tempi di risposta rispetto ai limiti Cloudflare Worker (12 / 25 ms)."""
    avgs: List[float] = []
    p95s: List[float] = []
    for lat in latencies:
        if not isinstance(lat, dict):
            continue
        if lat.get("avg") is not None:
            try:
                avgs.append(float(lat["avg"]))
            except Exception:
                pass
        if lat.get("p95") is not None:
            try:
                p95s.append(float(lat["p95"]))
            except Exception:
                pass
    if not avgs and not p95s:
        return None
    worst_avg = max(avgs) if avgs else 0.0
    worst_p95 = max(p95s) if p95s else 0.0
    if worst_avg <= 12.0 and worst_p95 <= 25.0:
        level, badge = "ok", "OK"
    elif worst_avg <= 16.0 and worst_p95 <= 35.0:
        level, badge = "warn", "ATTENZIONE"
    else:
        level, badge = "bad", "FUORI LIMITE"
    return {
        "level": level,
        "badge": badge,
        "avg": worst_avg,
        "p95": worst_p95,
    }


def format_server_latency(info: Dict[str, Any], pal: Palette) -> str:
    badge = info["badge"]
    if info["level"] == "ok":
        badge_disp = pal.green(badge)
    elif info["level"] == "warn":
        badge_disp = pal.yellow(badge)
    else:
        badge_disp = pal.red(badge)
    details = f"(media {_fmt_ms_val(info['avg'])} ms, p95 {_fmt_ms_val(info['p95'])} ms | limite: 12 / 25 ms)"
    return f"{badge_disp} {details}"


def merge_bench_files(target_path: Path, new_path: Path, seed_str: Optional[str]) -> int:
    """Combina un nuovo risultato benchMaestro.ts nella cache esistente (pooling esatto)."""
    new_obj = read_json(new_path)
    if not isinstance(new_obj, dict) or new_obj.get("score") is None or new_obj.get("boards") is None:
        print(f"ERRORE: file bench non valido: {new_path}", file=sys.stderr)
        return 1

    def to_run(obj: Dict[str, Any], seed_val: Optional[int] = None) -> Dict[str, Any]:
        run: Dict[str, Any] = {
            "boards": int(obj.get("boards") or 0),
            "games": int(obj.get("games") or 0),
            "score": float(obj["score"]),
            "ci95": float(obj.get("ci95") or 0.0),
            "firstPct": float(obj.get("firstPct") or 0.0),
        }
        if seed_val is not None:
            run["seed"] = seed_val
        elif obj.get("seed") is not None:
            run["seed"] = int(obj["seed"])
        if isinstance(obj.get("latency"), dict):
            run["latency"] = obj["latency"]
        return run

    new_seed: Optional[int] = None
    if seed_str is not None:
        try:
            new_seed = int(seed_str)
        except Exception:
            new_seed = None

    runs: List[Dict[str, Any]] = []
    existing = read_json(target_path) if target_path.exists() else None
    if isinstance(existing, dict) and existing.get("score") is not None:
        if isinstance(existing.get("runs"), list) and len(existing["runs"]) > 0:
            for r in existing["runs"]:
                if isinstance(r, dict) and r.get("boards") and r.get("score") is not None:
                    runs.append(r)
        else:
            runs.append(to_run(existing))

    runs.append(to_run(new_obj, new_seed))

    total_boards = sum(max(1, int(r["boards"])) for r in runs)
    total_games = sum(int(r.get("games") or 0) for r in runs)
    mean_score = sum(max(1, int(r["boards"])) * float(r["score"]) for r in runs) / total_boards
    mean_first = sum(max(1, int(r["boards"])) * float(r.get("firstPct") or 0.0) for r in runs) / total_boards

    if total_boards > 1:
        ss = 0.0
        for r in runs:
            n_k = max(1, int(r["boards"]))
            m_k = float(r["score"])
            ci_k = float(r.get("ci95") or 0.0)
            v_k = (n_k * ((ci_k / 1.96) ** 2)) if n_k > 1 else 0.0
            ss += (n_k - 1) * v_k + n_k * ((m_k - mean_score) ** 2)
        pooled_ci95 = 1.96 * math.sqrt((ss / (total_boards - 1)) / total_boards)
    else:
        pooled_ci95 = 0.0

    # Latency aggregate
    lat_avgs = [(max(1, int(r["boards"])), float(r["latency"]["avg"])) for r in runs if isinstance(r.get("latency"), dict) and r["latency"].get("avg") is not None]
    lat_p95s = [float(r["latency"]["p95"]) for r in runs if isinstance(r.get("latency"), dict) and r["latency"].get("p95") is not None]
    lat_maxs = [float(r["latency"]["max"]) for r in runs if isinstance(r.get("latency"), dict) and r["latency"].get("max") is not None]
    agg_lat: Optional[Dict[str, float]] = None
    if lat_avgs or lat_p95s or lat_maxs:
        agg_lat = {
            "avg": round(sum(n * a for n, a in lat_avgs) / max(1, sum(n for n, _ in lat_avgs)), 2) if lat_avgs else 0.0,
            "p95": round(max(lat_p95s), 2) if lat_p95s else 0.0,
            "max": round(max(lat_maxs), 2) if lat_maxs else 0.0,
        }

    merged: Dict[str, Any] = {
        "game": new_obj.get("game") or (existing.get("game") if isinstance(existing, dict) else None),
        "mode": new_obj.get("mode") or (existing.get("mode") if isinstance(existing, dict) else None),
        "players": int(new_obj.get("players") or (existing.get("players") if isinstance(existing, dict) else 4)),
        "boards": total_boards,
        "games": total_games,
        "score": round(mean_score, 5),
        "ci95": round(pooled_ci95, 5),
        "firstPct": round(mean_first, 2),
        "runs": runs,
    }
    if merged.get("mode") == "vsAvanzato":
        merged["elo"] = 2000 + pw_to_elo_delta(mean_score)
    if agg_lat is not None:
        merged["latency"] = agg_lat

    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_suffix(target_path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(merged, indent=2), encoding="utf-8")
    os.replace(tmp_path, target_path)
    return 0


def italy_tz():
    if ZoneInfo is not None:
        try:
            return ZoneInfo("Europe/Rome")
        except Exception:
            pass
    return timezone(timedelta(hours=1))


def parse_iso(s: Optional[str]) -> Optional[datetime]:
    if not s:
        return None
    raw = s.strip()
    if not raw:
        return None
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    # Normalize +HHMM / -HHMM without colon
    if re.search(r"[+-]\d{4}$", raw):
        raw = raw[:-2] + ":" + raw[-2:]
    # Trim nanoseconds to microseconds if present
    m = re.match(r"^(.*?\.)(\d{7,})([+-]\d{2}:\d{2})$", raw)
    if m:
        raw = f"{m.group(1)}{m.group(2)[:6]}{m.group(3)}"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def read_text(path: Path) -> str:
    try:
        if not path.exists():
            return ""
        return path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""


def read_json(path: Path) -> Any:
    txt = read_text(path).strip()
    if not txt:
        return None
    try:
        return json.loads(txt)
    except Exception:
        return None


def _find_updated_key(obj: Any) -> Optional[datetime]:
    if isinstance(obj, dict):
        for key in ("updated", "updateTime", "update_time", "timeUpdated"):
            if key in obj and isinstance(obj[key], str):
                dt = parse_iso(obj[key])
                if dt is not None:
                    return dt
        for val in obj.values():
            dt = _find_updated_key(val)
            if dt is not None:
                return dt
    elif isinstance(obj, list):
        best: Optional[datetime] = None
        for item in obj:
            dt = _find_updated_key(item)
            if dt is not None and (best is None or dt > best):
                best = dt
        return best
    return None


def extract_updated_ts(meta_path: Path) -> Optional[datetime]:
    data = read_json(meta_path)
    if data is None:
        return None
    return _find_updated_key(data)


def fmt_dur(sec: Optional[float]) -> str:
    if sec is None or not math.isfinite(sec):
        return "n/d"
    s = max(0, int(round(sec)))
    if s < 60:
        return f"{s}s"
    if s < 3600:
        m = s // 60
        rem_s = s % 60
        return f"{m}m {rem_s}s" if m < 5 and rem_s > 0 else f"{m}m"
    if s < 86400:
        h = s // 3600
        m = (s % 3600) // 60
        return f"{h}h {m:02d}m"
    d = s // 86400
    h = (s % 86400) // 3600
    return f"{d}g {h}h"


def fmt_eta_clock(now_utc: datetime, eta_sec: float) -> str:
    tz = italy_tz()
    now_local = now_utc.astimezone(tz)
    end_local = (now_utc + timedelta(seconds=max(0.0, eta_sec))).astimezone(tz)
    day_diff = (end_local.date() - now_local.date()).days
    hm = end_local.strftime("%H:%M")
    if day_diff == 0:
        return f"oggi {hm}"
    if day_diff == 1:
        return f"domani {hm}"
    return f"{end_local.strftime('%d/%m')} {hm}"


def fmt_eur(amount: float) -> str:
    return f"{amount:.2f}".replace(".", ",") + " €"


def pw_to_elo_delta(pw: float) -> int:
    clamped = max(0.125, min(0.875, pw))
    p_adj = (clamped - 0.12) / 0.76
    return int(round(800.0 * math.log10(p_adj / (1.0 - p_adj))))


def pw_ci_to_elo_ci(pw: float, ci95: Optional[float]) -> Optional[int]:
    if ci95 is None or ci95 <= 0.0:
        return None
    lo = pw_to_elo_delta(pw - ci95)
    hi = pw_to_elo_delta(pw + ci95)
    return max(1, int(round((hi - lo) / 2.0)))


def gen_scale_factor(gen: int) -> float:
    if gen <= 1:
        return 1.0
    if gen == 2:
        return 0.90
    return 0.75


def default_epochs_for_gen(gen: int, profile: str) -> int:
    if profile == "smoke":
        return 2
    return 10 if gen == 1 else 8


def parse_vm_info(vms_path: Path, now_utc: datetime) -> Dict[str, Any]:
    raw = read_json(vms_path)
    vm_items: List[Dict[str, Any]] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict) and str(item.get("name", "")).startswith("maestro"):
                vm_items.append(item)
        if not vm_items:
            vm_items = [item for item in raw if isinstance(item, dict)]

    if not vm_items:
        return {"active": False, "running": False, "rate_eur_h": DEFAULT_HOURLY_RATE_EUR}

    names: List[str] = []
    zones: List[str] = []
    machines: List[str] = []
    total_rate = 0.0
    total_cost = 0.0
    any_running = False
    max_uptime: Optional[float] = None
    min_created: Optional[datetime] = None
    max_run_sec: Optional[float] = None
    any_spot = False
    statuses: List[str] = []

    for item in vm_items:
        nm = str(item.get("name", "maestro"))
        zn = str(item.get("zone", "")).rsplit("/", 1)[-1]
        mc = str(item.get("machineType", "")).rsplit("/", 1)[-1]
        st = str(item.get("status", "UNKNOWN"))
        names.append(nm)
        if zn:
            zones.append(zn)
        if mc:
            machines.append(mc)
        statuses.append(st)
        if st.upper() == "RUNNING":
            any_running = True
        sched = item.get("scheduling") if isinstance(item.get("scheduling"), dict) else {}
        if str(sched.get("provisioningModel", "")).upper() == "SPOT" or bool(sched.get("preemptible")):
            any_spot = True
        mrd = sched.get("maxRunDuration")
        if isinstance(mrd, dict) and mrd.get("seconds") is not None:
            try:
                sec = float(mrd["seconds"])
                max_run_sec = sec if max_run_sec is None else max(max_run_sec, sec)
            except Exception:
                pass
        elif isinstance(mrd, str) and mrd.endswith("s"):
            try:
                sec = float(mrd[:-1])
                max_run_sec = sec if max_run_sec is None else max(max_run_sec, sec)
            except Exception:
                pass
        c_dt = parse_iso(item.get("creationTimestamp"))
        rate = HOURLY_RATE_EUR_BY_MACHINE.get(mc, DEFAULT_HOURLY_RATE_EUR)
        total_rate += rate
        if c_dt is not None:
            up = max(0.0, (now_utc - c_dt).total_seconds())
            total_cost += (up / 3600.0) * rate
            max_uptime = up if max_uptime is None else max(max_uptime, up)
            min_created = c_dt if min_created is None else min(min_created, c_dt)

    label_name = " + ".join(names) if len(names) > 1 else names[0]
    label_zone = ", ".join(dict.fromkeys(zones))
    label_machine = " + ".join(machines) if len(machines) > 1 else (machines[0] if machines else "")
    status = "RUNNING" if any_running else statuses[0]

    return {
        "active": True,
        "running": any_running,
        "name": label_name,
        "zone": label_zone,
        "machine": label_machine,
        "status": status,
        "is_spot": any_spot,
        "created_dt": min_created,
        "uptime_sec": max_uptime,
        "max_run_sec": max_run_sec,
        "rate_eur_h": total_rate,
        "cost_so_far": total_cost if max_uptime is not None else None,
    }


def parse_maestro_log(log_path: Path) -> Dict[str, Any]:
    text = read_text(log_path)
    if not text.strip():
        return {
            "exists": False,
            "milestones": [],
            "start_ts": {},
            "fatal_error": False,
            "error_lines": [],
            "resumed_vm": False,
        }

    lines = text.splitlines()
    tz = italy_tz()
    milestones: List[str] = []
    start_ts: Dict[str, datetime] = {}
    last_session_start_idx = 0

    for idx, line in enumerate(lines):
        if "Avvio Maestro VM" in line:
            last_session_start_idx = idx

    fatal_error = False
    error_lines: List[str] = []
    resumed_vm = False

    for idx, line in enumerate(lines):
        stripped = line.strip()
        if not stripped:
            continue
        ts_m = TS_BRACKET_RE.search(stripped)
        dt = parse_iso(ts_m.group(1)) if ts_m else None

        if idx >= last_session_start_idx:
            if "Ripristino checkpoint" in stripped:
                resumed_vm = True
            if "ERRORE FATALE" in stripped:
                fatal_error = True
                error_lines.append(stripped)
            elif fatal_error and len(error_lines) < 4 and "Auto-eliminazione" not in stripped:
                error_lines.append(stripped)

        if dt is not None:
            for g in ("tressette", "bisca"):
                if f"Avvio training {g}" in stripped:
                    start_ts[f"train_{g}"] = dt
                elif f"Avvio evaluation {g}" in stripped:
                    start_ts[f"eval_{g}"] = dt
                elif f"Avvio tuning {g}" in stripped:
                    start_ts[f"tuning_{g}"] = dt
                elif f"Avvio calibrazione ELO/personalità {g}" in stripped:
                    start_ts[f"calib_{g}"] = dt

        # Ignore rsync/transfer/apt noise
        if (
            stripped.startswith("Copying file://")
            or stripped.startswith("Average throughput")
            or stripped.startswith("...")
        ):
            continue

        if MILESTONE_RE.search(stripped):
            clean = re.sub(r"^===\s*", "", stripped)
            clean = re.sub(r"\s*===$", "", clean)
            if dt is not None:
                msg = TS_BRACKET_RE.sub("", clean, count=1).strip()
                msg = re.sub(r"^[-:]\s*", "", msg)
                hhmm = dt.astimezone(tz).strftime("%H:%M")
                milestones.append(f"{hhmm}  {msg}")
            else:
                milestones.append(clean)

    return {
        "exists": True,
        "milestones": milestones[-8:],
        "start_ts": start_ts,
        "fatal_error": fatal_error,
        "error_lines": error_lines,
        "resumed_vm": resumed_vm,
    }


def count_shards_for_gen(shards_path: Path, gen: int, phase_prefix: str) -> int:
    text = read_text(shards_path)
    if not text:
        return 0
    pat = re.compile(rf"/g{gen}/{phase_prefix}_s\d+\.bin\s*$")
    count = 0
    for line in text.splitlines():
        if pat.search(line.strip()):
            count += 1
    return count


def parse_train_log(game: str, log_path: Path, state_path: Path) -> Dict[str, Any]:
    text = read_text(log_path)
    state = read_json(state_path)
    state_completed = 0
    state_partial_play_done = False
    state_partial_gen: Optional[int] = None
    if isinstance(state, dict):
        try:
            state_completed = int(state.get("completedGen", 0))
        except Exception:
            state_completed = 0
        partial = state.get("partial")
        if isinstance(partial, dict):
            state_partial_play_done = bool(partial.get("playDone"))
            if partial.get("gen") is not None:
                try:
                    state_partial_gen = int(partial["gen"])
                except Exception:
                    pass

    profile = "cloud"
    arch = ""
    workers = 0
    shards_per_gen = 62
    worlds = 12
    total_gens = DEFAULT_GENS
    header_epochs: Optional[int] = None

    # Map (gen, phase) -> dict; phase is "play" for tressette, "play"/"bid" for bisca
    phases: Dict[Tuple[int, str], Dict[str, Any]] = {}
    cur_key: Optional[Tuple[int, str]] = None
    cur_gen = 0
    cur_phase = "play"
    done_all = False
    has_log = bool(text.strip())

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if game == "tressette":
            hm = HEADER_TRESSETTE_RE.search(line)
            if hm:
                profile = hm.group(1)
                arch = hm.group(2) or hm.group(3) or "v4"
                workers, shards_per_gen, worlds, total_gens = (
                    int(hm.group(4)), int(hm.group(5)), int(hm.group(6)), int(hm.group(7))
                )
                if hm.group(8):
                    header_epochs = int(hm.group(8))
                continue
            gm = TRESSETTE_GEN_RE.search(line)
            if gm:
                cur_gen = int(gm.group(1))
                total_gens = int(gm.group(2))
                cur_phase = "play"
                cur_key = (cur_gen, cur_phase)
                phases[cur_key] = {
                    "gen": cur_gen,
                    "phase": cur_phase,
                    "units": int(gm.group(3)),
                    "skipped_shards": 0,
                    "data_sec": None,
                    "new_groups": None,
                    "total_groups": None,
                    "total_pairs": None,
                    "init": None,
                    "epochs": [],
                    "last_epoch": 0,
                    "total_epochs": header_epochs or default_epochs_for_gen(cur_gen, profile),
                    "train_sec": None,
                    "completed": False,
                }
                continue
            dm = TRESSETTE_DATA_RE.search(line)
            if dm and cur_key in phases:
                rec = phases[cur_key]
                rec["data_sec"] = float(dm.group(1))
                if dm.group(2) is not None:
                    rec["new_groups"] = int(dm.group(2))
                    rec["total_groups"] = int(dm.group(5))
                    rec["total_pairs"] = int(dm.group(6))
                continue
            cm = TRESSETTE_DONE_GEN_RE.search(line)
            if cm:
                g_num = int(cm.group(1))
                key = (g_num, "play")
                if key not in phases:
                    phases[key] = {"gen": g_num, "phase": "play", "epochs": [], "total_epochs": default_epochs_for_gen(g_num, profile)}
                phases[key]["train_sec"] = float(cm.group(2))
                phases[key]["completed"] = True
                continue
        else:
            hm = HEADER_BISCA_RE.search(line)
            if hm:
                profile = hm.group(1)
                arch = hm.group(2) or hm.group(3) or "v4"
                workers, shards_per_gen, worlds, total_gens = (
                    int(hm.group(4)), int(hm.group(5)), int(hm.group(6)), int(hm.group(7))
                )
                if hm.group(8):
                    header_epochs = int(hm.group(8))
                continue
            gm = BISCA_GEN_RE.search(line)
            if gm:
                cur_phase = gm.group(1).lower()
                cur_gen = int(gm.group(2))
                total_gens = int(gm.group(3))
                cur_key = (cur_gen, cur_phase)
                phases[cur_key] = {
                    "gen": cur_gen,
                    "phase": cur_phase,
                    "units": int(gm.group(4)),
                    "skipped_shards": 0,
                    "data_sec": None,
                    "new_groups": None,
                    "total_groups": None,
                    "total_pairs": None,
                    "init": None,
                    "epochs": [],
                    "last_epoch": 0,
                    "total_epochs": header_epochs or default_epochs_for_gen(cur_gen, profile),
                    "train_sec": None,
                    "completed": False,
                }
                continue
            dm = BISCA_DATA_RE.search(line)
            if dm:
                ph = dm.group(1).lower()
                key = (cur_gen, ph) if cur_key and cur_key[1] == ph else cur_key
                if key in phases:
                    rec = phases[key]
                    rec["data_sec"] = float(dm.group(2))
                    if dm.group(3) is not None:
                        rec["new_groups"] = int(dm.group(3))
                        rec["total_groups"] = int(dm.group(6))
                        rec["total_pairs"] = int(dm.group(7))
                continue
            cm = BISCA_DONE_GEN_RE.search(line)
            if cm:
                ph = cm.group(1).lower()
                g_num = int(cm.group(2))
                key = (g_num, ph)
                if key not in phases:
                    phases[key] = {"gen": g_num, "phase": ph, "epochs": [], "total_epochs": default_epochs_for_gen(g_num, profile)}
                phases[key]["train_sec"] = float(cm.group(3))
                phases[key]["completed"] = True
                continue

        sm = SKIP_SHARDS_RE.search(line)
        if sm and cur_key in phases:
            phases[cur_key]["skipped_shards"] = int(sm.group(1))
            continue

        im = INIT_RE.search(line)
        if im and cur_key in phases:
            phases[cur_key]["init"] = {
                "valLoss": float(im.group(3)),
                "top1": float(im.group(4)),
                "regret": float(im.group(5)),
            }
            continue

        em = EPOCH_RE.search(line)
        if em and cur_key in phases:
            ep_num = int(em.group(1))
            ep_tot = int(em.group(2))
            ep_rec = {
                "epoch": ep_num,
                "total": ep_tot,
                "lr": em.group(3),
                "valLoss": float(em.group(4)),
                "top1": float(em.group(5)),
                "regret": float(em.group(6)),
            }
            phases[cur_key]["epochs"].append(ep_rec)
            phases[cur_key]["last_epoch"] = ep_num
            phases[cur_key]["total_epochs"] = ep_tot
            continue

        am = COMPLETED_ALL_RE.search(line) or ALREADY_DONE_RE.search(line)
        if am:
            c_gen = int(am.group(1))
            t_gen = int(am.group(2))
            total_gens = t_gen
            if c_gen >= t_gen:
                done_all = True

    # Integrate state.json truth
    if state_completed >= total_gens and total_gens > 0 and state_completed > 0:
        done_all = True
    for g in range(1, state_completed + 1):
        for ph in (("play",) if game == "tressette" else ("play", "bid")):
            if (g, ph) in phases:
                phases[(g, ph)]["completed"] = True
    if game == "bisca" and state_partial_play_done and state_partial_gen is not None:
        if (state_partial_gen, "play") in phases:
            phases[(state_partial_gen, "play")]["completed"] = True

    return {
        "game": game,
        "has_log": has_log,
        "profile": profile,
        "arch": arch,
        "workers": workers,
        "shards_per_gen": max(1, shards_per_gen),
        "worlds": worlds,
        "total_gens": max(1, total_gens),
        "header_epochs": header_epochs,
        "state_completed": state_completed,
        "state_partial_gen": state_partial_gen,
        "state_partial_play_done": state_partial_play_done,
        "phases": phases,
        "cur_gen": cur_gen,
        "cur_phase": cur_phase,
        "done": done_all,
    }


def _phase_pair_epochs(rec: Dict[str, Any]) -> Optional[float]:
    pairs = rec.get("total_pairs")
    tot_ep = rec.get("total_epochs")
    if pairs and tot_ep:
        return float(pairs) * float(tot_ep)
    return None


def _estimate_sec_per_pair_epoch(
    game: str,
    phase: str,
    phases: Dict[Tuple[int, str], Dict[str, Any]],
) -> Tuple[Optional[float], bool]:
    # Direct completed phases of same type
    tot_sec = 0.0
    tot_pe = 0.0
    for (_, ph), rec in phases.items():
        if ph == phase and rec.get("completed") and rec.get("train_sec"):
            pe = _phase_pair_epochs(rec)
            if pe and pe > 0:
                tot_sec += float(rec["train_sec"])
                tot_pe += pe
    if tot_pe > 0:
        return tot_sec / tot_pe, False

    # Proxy: for Bisca BID, reuse completed PLAY rate if available
    if game == "bisca" and phase == "bid":
        for (_, ph), rec in phases.items():
            if ph == "play" and rec.get("completed") and rec.get("train_sec"):
                pe = _phase_pair_epochs(rec)
                if pe and pe > 0:
                    tot_sec += float(rec["train_sec"])
                    tot_pe += pe
        if tot_pe > 0:
            return tot_sec / tot_pe, True

    return None, False


def _estimate_data_sec(
    game: str,
    phase: str,
    gen: int,
    phases: Dict[Tuple[int, str], Dict[str, Any]],
    profile: str,
) -> float:
    rec = phases.get((gen, phase))
    if rec and rec.get("data_sec") is not None:
        return float(rec["data_sec"])
    if profile == "smoke":
        return 3.0
    key = "tressette" if game == "tressette" else f"bisca_{phase}"
    if gen == 1:
        return DEFAULT_DATA_G1_SEC[key]
    measured_gn = [
        float(r["data_sec"])
        for (g, ph), r in phases.items()
        if g >= 2 and ph == phase and r.get("data_sec") is not None
    ]
    if measured_gn:
        return sum(measured_gn) / len(measured_gn)
    return DEFAULT_DATA_GN_SEC[key]


def gen_pair_ratio(game: str, gen: int) -> float:
    if gen <= 1:
        return 1.0
    if game == "tressette":
        return 0.89 if gen == 2 else 0.73
    return 0.91 if gen == 2 else 0.77


def _estimate_phase_train_sec(
    game: str,
    phase: str,
    gen: int,
    parsed: Dict[str, Any],
    ref_g1_rate: Optional[float],
    ref_g1_pairs: Optional[float],
    fallback_rate_from_elapsed: Optional[float],
) -> Tuple[Optional[float], bool]:
    phases = parsed["phases"]
    rec = phases.get((gen, phase))
    if rec and rec.get("completed") and rec.get("train_sec") is not None:
        return float(rec["train_sec"]), False

    rate, is_proxy = _estimate_sec_per_pair_epoch(game, phase, phases)
    if rate is None and fallback_rate_from_elapsed is not None:
        rate = fallback_rate_from_elapsed
        is_proxy = True

    # Fallback for v4 logs without total_pairs: average completed train_sec of same phase (or play proxy)
    if rate is None:
        done_times = [
            float(r["train_sec"])
            for (_, ph), r in phases.items()
            if ph == phase and r.get("completed") and r.get("train_sec") is not None
        ]
        if done_times:
            return sum(done_times) / len(done_times), False
        if game == "bisca" and phase == "bid":
            play_times = [
                float(r["train_sec"])
                for (_, ph), r in phases.items()
                if ph == "play" and r.get("completed") and r.get("train_sec") is not None
            ]
            if play_times:
                return sum(play_times) / len(play_times), True
        if parsed.get("profile") == "smoke":
            return 5.0, True
        return 90.0, True

    # If this phase already knows its exact pair count, use it directly
    if rec and rec.get("total_pairs") and rec.get("total_epochs"):
        return rate * float(rec["total_pairs"]) * float(rec["total_epochs"]), is_proxy

    proj_epochs = parsed.get("header_epochs") or default_epochs_for_gen(gen, parsed["profile"])

    # For gen >= 3, prefer average measured total_pairs from previous gen >= 3 phases of same type
    if gen >= 3:
        measured_g3_pairs = [
            float(r["total_pairs"])
            for (g, ph), r in phases.items()
            if g >= 3 and ph == phase and r.get("total_pairs")
        ]
        if measured_g3_pairs:
            avg_pairs = sum(measured_g3_pairs) / len(measured_g3_pairs)
            return rate * avg_pairs * proj_epochs, is_proxy

    # Otherwise project from gen 1 pair count of same phase (or play proxy for bisca bid)
    base_pairs = ref_g1_pairs
    if base_pairs is None:
        g1 = phases.get((1, phase))
        if g1 and g1.get("total_pairs"):
            base_pairs = float(g1["total_pairs"])
        elif game == "bisca":
            g1p = phases.get((1, "play"))
            if g1p and g1p.get("total_pairs"):
                base_pairs = float(g1p["total_pairs"])
    if base_pairs is None:
        return None, True

    if gen == 1:
        proj_pairs = base_pairs
    else:
        proj_pairs = base_pairs * gen_pair_ratio(game, gen)

    return rate * proj_pairs * proj_epochs, is_proxy


def build_phase_history_lines(
    phases: Dict[Tuple[int, str], Dict[str, Any]],
    phase: str,
    total_gens: int,
    cur_gen: int,
    cur_phase: str,
    done: bool,
    shards_done: int,
    shards_per_gen: int,
    profile: str,
) -> List[str]:
    out: List[str] = []
    gens = sorted(
        {
            g
            for (g, ph), r in phases.items()
            if ph == phase and (r.get("epochs") or r.get("init") or (g == cur_gen and ph == cur_phase and not done))
        }
    )
    if not gens:
        return out

    g1_init = (phases.get((1, phase)) or {}).get("init")
    if g1_init:
        col_t = f"top1 {g1_init['top1']:4.1f}%".ljust(20)
        col_r = f"regret {g1_init['regret']:.3f}".ljust(23)
        col_l = f"loss {g1_init['valLoss']:.4f}"
        out.append(f"Inizio  : {col_t} | {col_r} | {col_l}")

    prev_ref = g1_init
    for g in gens:
        rec = phases.get((g, phase))
        if rec is None:
            continue
        eps = rec.get("epochs") or []
        if eps:
            ep = eps[-1]
            if prev_ref is not None:
                d_t = ep["top1"] - prev_ref["top1"]
                d_r = ep["regret"] - prev_ref["regret"]
                d_l = ep["valLoss"] - prev_ref["valLoss"]
                col_t = f"top1 {ep['top1']:4.1f}% ({d_t:+.1f})".ljust(20)
                col_r = f"regret {ep['regret']:.3f} ({d_r:+.3f})".ljust(23)
                col_l = f"loss {ep['valLoss']:.4f} ({d_l:+.4f})".ljust(22)
            else:
                col_t = f"top1 {ep['top1']:4.1f}%".ljust(20)
                col_r = f"regret {ep['regret']:.3f}".ljust(23)
                col_l = f"loss {ep['valLoss']:.4f}".ljust(22)

            if rec.get("completed") and rec.get("train_sec") is not None:
                tag = fmt_dur(float(rec.get("data_sec") or 0.0) + float(rec["train_sec"]))
            else:
                tag = f"Ep {ep['epoch']}/{ep['total']}"
            out.append(f"Gen {g:2d}  : {col_t} | {col_r} | {col_l}  [{tag}]")
            prev_ref = ep
        elif g == cur_gen and phase == cur_phase and not done:
            if rec.get("data_sec") is None:
                out.append(f"Gen {g:2d}  : generazione dati     [shard {shards_done}/{shards_per_gen}]")
            else:
                tot_ep = rec.get("total_epochs", parsed.get("header_epochs") or default_epochs_for_gen(g, profile))
                out.append(f"Gen {g:2d}  : dati pronti ({rec['data_sec']:.1f}s)  [Ep 0/{tot_ep}]")

    return out


def analyze_game_training(
    game: str,
    parsed: Dict[str, Any],
    shards_path: Path,
    train_start_ts: Optional[datetime],
    train_meta_ts: Optional[datetime],
    now_utc: datetime,
    vm_running: bool,
    resumed_vm: bool,
    sync_age_sec: Optional[float],
) -> Dict[str, Any]:
    total_gens = parsed["total_gens"]
    phase_list = ("play",) if game == "tressette" else ("play", "bid")
    phases = parsed["phases"]
    shards_per_gen = parsed["shards_per_gen"]
    profile = parsed["profile"]

    if not parsed["has_log"] and parsed["state_completed"] == 0:
        return {
            "game": game,
            "started": False,
            "done": False,
            "pct": 0.0,
            "eta_sec": None,
            "provisional": True,
            "total_est_sec": None,
            "status_line": "in attesa di avvio",
            "metrics_line": None,
            "trend_line": None,
            "gen_times_line": None,
            "history_lines": [],
            "history_sections": [],
            "cur_gen": 0,
            "total_gens": total_gens,
            "profile": profile,
        }

    # Fallback rate during Gen 1 before any phase finishes (only if not resumed & epoch >= 2)
    fallback_rate: Optional[float] = None
    g1_rec = phases.get((1, "play"))
    if (
        g1_rec
        and not g1_rec.get("completed")
        and g1_rec.get("last_epoch", 0) >= 2
        and g1_rec.get("data_sec") is not None
        and g1_rec.get("total_pairs")
        and train_start_ts is not None
        and not resumed_vm
    ):
        ref_ts = train_meta_ts if (train_meta_ts and train_meta_ts > train_start_ts) else now_utc
        elapsed_total = (ref_ts - train_start_ts).total_seconds()
        elapsed_train = elapsed_total - float(g1_rec["data_sec"])
        if elapsed_train >= 30.0:
            # Epochs are logged every 2 (2, 4, 6, 8, 10): midpoint between k and k+2
            tot_ep = float(g1_rec.get("total_epochs", default_epochs_for_gen(1, profile)))
            eff_epochs = min(tot_ep, float(g1_rec["last_epoch"]) + 1.0)
            fallback_rate = elapsed_train / (float(g1_rec["total_pairs"]) * eff_epochs)

    # Determine active generation & phase
    cur_gen = parsed["cur_gen"] or max(1, parsed["state_completed"] + 1)
    cur_gen = min(cur_gen, total_gens)
    cur_phase = parsed["cur_phase"] if parsed["cur_phase"] in phase_list else phase_list[0]
    if parsed["done"]:
        cur_gen = total_gens
        cur_phase = phase_list[-1]

    # Check shard progress if active phase hasn't finished data generation
    active_rec = phases.get((cur_gen, cur_phase))
    shards_done = 0
    if not parsed["done"] and active_rec is not None and active_rec.get("data_sec") is None:
        shards_done = count_shards_for_gen(shards_path, cur_gen, cur_phase)
        if shards_done == 0 and active_rec.get("skipped_shards"):
            shards_done = int(active_rec["skipped_shards"])
        shards_done = min(shards_done, shards_per_gen)

    # Compute total & done time estimates
    done_sec = 0.0
    total_sec = 0.0
    all_have_train_est = True
    any_provisional = False

    # Weight fallback for percentage if ETA cannot yet be calibrated
    weight_done = 0.0
    weight_total = 0.0

    for g in range(1, total_gens + 1):
        gf = gen_scale_factor(g)
        for ph in phase_list:
            w_phase = gf
            weight_total += w_phase
            rec = phases.get((g, ph))

            d_est = _estimate_data_sec(game, ph, g, phases, profile)
            t_est, t_prov = _estimate_phase_train_sec(
                game, ph, g, parsed, None, None, fallback_rate
            )
            if t_est is None:
                all_have_train_est = False
            elif t_prov:
                any_provisional = True

            if rec and rec.get("completed"):
                weight_done += w_phase
                if t_est is not None:
                    done_sec += d_est + t_est
                    total_sec += d_est + t_est
                continue

            if parsed["done"] or g <= parsed["state_completed"]:
                weight_done += w_phase
                if t_est is not None:
                    done_sec += d_est + t_est
                    total_sec += d_est + t_est
                continue

            # Partial progress inside active phase
            if g == cur_gen and ph == cur_phase and rec is not None:
                if rec.get("data_sec") is None:
                    frac_d = shards_done / max(1, shards_per_gen)
                    weight_done += w_phase * (0.12 * frac_d)
                    if t_est is not None:
                        done_sec += d_est * frac_d
                        total_sec += d_est + t_est
                else:
                    ep_done = rec.get("last_epoch", 0)
                    ep_tot = max(1, rec.get("total_epochs", default_epochs_for_gen(g, profile)))
                    frac_t = min(0.99, ep_done / ep_tot)
                    weight_done += w_phase * (0.12 + 0.88 * frac_t)
                    if t_est is not None:
                        done_sec += d_est + t_est * frac_t
                        total_sec += d_est + t_est
            else:
                if t_est is not None:
                    total_sec += d_est + t_est

    has_g2_data = any(
        g >= 2 and r.get("data_sec") is not None
        for (g, _), r in phases.items()
    )
    if total_gens >= 2 and not has_g2_data and not parsed["done"]:
        any_provisional = True

    if parsed["done"]:
        pct = 100.0
        eta_sec: Optional[float] = 0.0
        any_provisional = False
    elif all_have_train_est and total_sec > 0:
        raw_rem = max(0.0, total_sec - done_sec)
        if vm_running and sync_age_sec is not None and sync_age_sec > 0:
            adj = min(min(sync_age_sec, 300.0), raw_rem)
            raw_rem -= adj
            done_sec = min(total_sec, done_sec + adj)
        pct = max(0.0, min(99.5, (done_sec / total_sec) * 100.0))
        eta_sec = raw_rem
    else:
        pct = max(0.0, min(99.0, (weight_done / max(1e-9, weight_total)) * 100.0))
        eta_sec = None
        any_provisional = True

    # Status line
    if parsed["done"]:
        status_line = f"completato ({total_gens}/{total_gens} gen)"
    elif active_rec is None:
        status_line = f"Gen {cur_gen}/{total_gens} · inizializzazione"
    else:
        phase_lbl = ""
        if game == "bisca":
            phase_lbl = "PLAY · " if cur_phase == "play" else "BID · "
        if active_rec.get("data_sec") is None:
            status_line = (
                f"Gen {cur_gen}/{total_gens} · {phase_lbl}generazione dati "
                f"(shard {shards_done}/{shards_per_gen})"
            )
        elif active_rec.get("last_epoch", 0) == 0:
            status_line = (
                f"Gen {cur_gen}/{total_gens} · {phase_lbl}dati pronti ({active_rec['data_sec']:.1f}s), "
                f"avvio epoche (0/{active_rec.get('total_epochs', 10)})"
            )
        else:
            last_ep = active_rec["epochs"][-1]
            status_line = (
                f"Gen {cur_gen}/{total_gens} · {phase_lbl}Epoch {last_ep['epoch']}/{last_ep['total']} "
                f"(lr {last_ep['lr']})"
            )

    # Metrics line (latest phase Init -> Ep)
    metrics_line: Optional[str] = None
    m_rec = active_rec
    if m_rec is None or (not m_rec.get("init") and not m_rec.get("epochs")):
        # Fall back to last phase with metrics
        for key in sorted(phases.keys(), reverse=True):
            if phases[key].get("init") or phases[key].get("epochs"):
                m_rec = phases[key]
                break
    if m_rec is not None:
        init = m_rec.get("init")
        epochs = m_rec.get("epochs") or []
        if init and epochs:
            last = epochs[-1]
            metrics_line = (
                f"valLoss {init['valLoss']:.4f} → {last['valLoss']:.4f} | "
                f"top1 {init['top1']:.1f}% → {last['top1']:.1f}% | "
                f"regret {init['regret']:.3f} → {last['regret']:.3f}"
            )
        elif init:
            metrics_line = (
                f"Init: valLoss {init['valLoss']:.4f} | "
                f"top1 {init['top1']:.1f}% | regret {init['regret']:.3f}"
            )

    # Trend across generations (compare Gen 1 final vs latest gen final for main play phase)
    trend_line: Optional[str] = None
    completed_play_gens = sorted(
        g for (g, ph), r in phases.items() if ph == "play" and r.get("epochs") and (r.get("completed") or g == cur_gen)
    )
    if len(completed_play_gens) >= 2:
        g_first = completed_play_gens[0]
        g_last = completed_play_gens[-1]
        e1 = phases[(g_first, "play")]["epochs"][-1]
        e2 = phases[(g_last, "play")]["epochs"][-1]
        d_top1 = e2["top1"] - e1["top1"]
        d_reg = e2["regret"] - e1["regret"]
        sign_t = "+" if d_top1 >= 0 else ""
        sign_r = "+" if d_reg >= 0 else ""
        trend_line = (
            f"Trend Gen {g_first}→{g_last}: top1 {e1['top1']:.1f}% → {e2['top1']:.1f}% ({sign_t}{d_top1:.1f}%) | "
            f"regret {e1['regret']:.3f} → {e2['regret']:.3f} ({sign_r}{d_reg:.3f})"
        )

    # Completed gen durations summary (last 3)
    gen_durs: List[str] = []
    for g in range(1, total_gens + 1):
        if game == "tressette":
            r = phases.get((g, "play"))
            if r and r.get("completed") and r.get("train_sec") is not None:
                tot_g = float(r.get("data_sec") or 0.0) + float(r["train_sec"])
                gen_durs.append(f"G{g} {fmt_dur(tot_g)}")
        else:
            rp = phases.get((g, "play"))
            rb = phases.get((g, "bid"))
            if rp and rb and rp.get("completed") and rb.get("completed") and rp.get("train_sec") and rb.get("train_sec"):
                tot_g = (
                    float(rp.get("data_sec") or 0.0) + float(rp["train_sec"])
                    + float(rb.get("data_sec") or 0.0) + float(rb["train_sec"])
                )
                gen_durs.append(f"G{g} {fmt_dur(tot_g)}")
    gen_times_line = " | ".join(gen_durs[-4:]) if gen_durs else None

    # Full gen-by-gen history sections with deltas on all 3 metrics (top1, reg, loss)
    history_sections: List[Tuple[str, List[str]]] = []
    if game == "tressette":
        play_lines = build_phase_history_lines(
            phases, "play", total_gens, cur_gen, cur_phase, parsed["done"], shards_done, shards_per_gen, profile
        )
        if play_lines:
            history_sections.append(("Storico gen-per-gen", play_lines))
    else:
        play_lines = build_phase_history_lines(
            phases, "play", total_gens, cur_gen, cur_phase, parsed["done"], shards_done, shards_per_gen, profile
        )
        bid_lines = build_phase_history_lines(
            phases, "bid", total_gens, cur_gen, cur_phase, parsed["done"], shards_done, shards_per_gen, profile
        )
        if play_lines:
            history_sections.append(("Storico PLAY (gen-per-gen)", play_lines))
        if bid_lines:
            history_sections.append(("Storico BID  (gen-per-gen)", bid_lines))
        elif play_lines and not parsed["done"]:
            history_sections.append(("Storico BID  (gen-per-gen)", ["(in attesa fine PLAY Gen 1)"]))

    history_lines: List[str] = [ln for _, sec_lines in history_sections for ln in sec_lines]

    return {
        "game": game,
        "started": True,
        "done": parsed["done"],
        "pct": pct,
        "eta_sec": eta_sec,
        "provisional": any_provisional,
        "total_est_sec": total_sec if (all_have_train_est and total_sec > 0) else None,
        "status_line": status_line,
        "metrics_line": metrics_line,
        "trend_line": trend_line,
        "gen_times_line": gen_times_line,
        "history_lines": history_lines,
        "history_sections": history_sections,
        "cur_gen": cur_gen,
        "total_gens": total_gens,
        "profile": profile,
        "eta_hint": (
            f"in calcolo (attesa Epoch 2/{active_rec.get('total_epochs', 10)})"
            if (active_rec and active_rec.get("last_epoch", 0) < 2 and eta_sec is None)
            else "in calcolo"
        ),
    }


def collect_vs_prod_rows(
    game: str,
    eval_log_path: Path,
    eval_report_path: Path,
    vs_prod_dir: Optional[Path],
) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Raccoglie i confronti h2h 4p gen-per-gen contro il Maestro pre-VM.

    Priorità sorgenti: live (cache --vs-prod) < screen (eval) < final (eval).
    """
    priority = {"live": 1, "screen": 2, "final": 3}
    by_gen: Dict[int, Dict[str, Any]] = {}
    prod_elo_info: Optional[Dict[str, Any]] = None

    def upsert(gen: int, score: float, ci95: float, source: str, **extra: Any) -> None:
        existing = by_gen.get(gen)
        if existing is not None and priority.get(existing["source"], 0) > priority.get(source, 0):
            return
        row: Dict[str, Any] = {
            "gen": gen,
            "score": float(score),
            "ci95": float(ci95),
            "elo_delta": pw_to_elo_delta(float(score)),
            "h2h_elo_ci": pw_ci_to_elo_ci(float(score), float(ci95)),
            "source": source,
        }
        row.update(extra)
        by_gen[gen] = row

    # 1. Cached live results from --vs-prod
    if vs_prod_dir is not None and vs_prod_dir.is_dir():
        prod_file = vs_prod_dir / f"{game}_prod_elo.json"
        if prod_file.is_file():
            pobj = read_json(prod_file)
            if isinstance(pobj, dict) and pobj.get("elo") is not None:
                p_elo_ci = (
                    pw_ci_to_elo_ci(float(pobj["score"]), float(pobj["ci95"]))
                    if (pobj.get("score") is not None and pobj.get("ci95") is not None)
                    else None
                )
                prod_elo_info = {
                    "elo": int(pobj["elo"]),
                    "elo_ci": p_elo_ci,
                    "source": "live",
                    "boards": int(pobj.get("boards") or 0),
                }

        pat = re.compile(rf"^{re.escape(game)}_gen(\d+)\.json$")
        for p in sorted(vs_prod_dir.iterdir()):
            m = pat.match(p.name)
            if not m:
                continue
            obj = read_json(p)
            if not isinstance(obj, dict) or obj.get("score") is None:
                continue
            upsert(
                int(m.group(1)),
                float(obj["score"]),
                float(obj.get("ci95") or 0.0),
                "live",
                boards=int(obj.get("boards") or 0),
            )

    # 2. Parse eval.log (in case eval is running or finished)
    eval_text = read_text(eval_log_path)
    if eval_text.strip():
        for line in eval_text.splitlines():
            ms = EVAL_SCREEN_ROW_RE.search(line)
            if ms:
                upsert(int(ms.group(1)), float(ms.group(2)), float(ms.group(3)), "screen")
                continue
            mp = EVAL_PROD_ROW_RE.search(line)
            if mp:
                prod_elo_info = {
                    "elo": int(mp.group(3)),
                    "elo_ci": pw_ci_to_elo_ci(float(mp.group(1)), float(mp.group(2))),
                    "source": "eval",
                    "boards": 0,
                }
                continue
            mf = EVAL_FULL_ROW_RE.search(line)
            if mf:
                upsert(
                    int(mf.group(1)),
                    float(mf.group(2)),
                    float(mf.group(3)),
                    "final",
                    h2h6p=float(mf.group(4)),
                    elo=int(mf.group(6)),
                )

    # 3. Parse eval/report.json (authoritative)
    report = read_json(eval_report_path)
    if isinstance(report, dict):
        prod = report.get("productionVsAvanzato4p")
        if isinstance(prod, dict) and prod.get("elo") is not None:
            p_elo_ci = (
                pw_ci_to_elo_ci(float(prod["score"]), float(prod["ci95"]))
                if (prod.get("score") is not None and prod.get("ci95") is not None)
                else None
            )
            prod_elo_info = {
                "elo": int(prod["elo"]),
                "elo_ci": p_elo_ci,
                "source": "eval",
                "boards": int(prod.get("boards") or 0),
            }
        for s in report.get("screening") or []:
            if isinstance(s, dict) and s.get("gen") is not None and s.get("score") is not None:
                upsert(int(s["gen"]), float(s["score"]), float(s.get("ci95") or 0.0), "screen")
        for f in report.get("finalists") or []:
            if not isinstance(f, dict) or f.get("gen") is None:
                continue
            h4 = f.get("h2h4p") or {}
            h6 = f.get("h2h6p") or {}
            va = f.get("vsAvanzato4p") or {}
            if h4.get("score") is None:
                continue
            extra: Dict[str, Any] = {}
            if h6.get("score") is not None:
                extra["h2h6p"] = float(h6["score"])
            if va.get("elo") is not None:
                extra["elo"] = int(va["elo"])
            if va.get("score") is not None and va.get("ci95") is not None:
                extra["elo_ci"] = pw_ci_to_elo_ci(float(va["score"]), float(va["ci95"]))
            upsert(int(f["gen"]), float(h4["score"]), float(h4.get("ci95") or 0.0), "final", **extra)

    rows = [by_gen[g] for g in sorted(by_gen.keys())]
    prev_elo: Optional[int] = None
    prev_gen: Optional[int] = None
    for row in rows:
        row["step_delta"] = (row["elo_delta"] - prev_elo) if prev_elo is not None else None
        row["prev_gen"] = prev_gen if prev_elo is not None else None
        prev_elo = row["elo_delta"]
        prev_gen = row["gen"]
    return rows, prod_elo_info


def collect_vs_prod_6p_rows(
    game: str,
    eval_log_path: Path,
    eval_report_path: Path,
    vs_prod_dir: Optional[Path],
) -> List[Dict[str, Any]]:
    """Raccoglie i confronti h2h 6p contro il Maestro pre-VM (final > live)."""
    priority = {"live": 1, "final": 2}
    by_gen: Dict[int, Dict[str, Any]] = {}

    def upsert(gen: int, score: float, ci95: float, source: str, boards: int = 0) -> None:
        existing = by_gen.get(gen)
        if existing is not None and priority.get(existing["source"], 0) > priority.get(source, 0):
            return
        by_gen[gen] = {
            "gen": gen,
            "score": float(score),
            "ci95": float(ci95),
            "elo_delta": pw_to_elo_delta(float(score)),
            "h2h_elo_ci": pw_ci_to_elo_ci(float(score), float(ci95)),
            "source": source,
            "boards": boards,
        }

    if vs_prod_dir is not None and vs_prod_dir.is_dir():
        pat = re.compile(rf"^{re.escape(game)}_6p_gen(\d+)\.json$")
        for p in sorted(vs_prod_dir.iterdir()):
            m = pat.match(p.name)
            if not m:
                continue
            obj = read_json(p)
            if not isinstance(obj, dict) or obj.get("score") is None:
                continue
            upsert(int(m.group(1)), float(obj["score"]), float(obj.get("ci95") or 0.0), "live", int(obj.get("boards") or 0))

    eval_text = read_text(eval_log_path)
    if eval_text.strip():
        for line in eval_text.splitlines():
            mf = EVAL_FULL_ROW_RE.search(line)
            if mf:
                upsert(int(mf.group(1)), float(mf.group(4)), float(mf.group(5)), "final")

    report = read_json(eval_report_path)
    if isinstance(report, dict):
        for f in report.get("finalists") or []:
            if not isinstance(f, dict) or f.get("gen") is None:
                continue
            h6 = f.get("h2h6p") or {}
            if h6.get("score") is not None:
                upsert(int(f["gen"]), float(h6["score"]), float(h6.get("ci95") or 0.0), "final", int(h6.get("boards") or 0))

    return [by_gen[g] for g in sorted(by_gen.keys())]


def get_prevm_baseline_info(game: str, prevm_eval_report_path: Path) -> Dict[str, Any]:
    """Restituisce la baseline ELO ufficiale del Maestro pre-VM (da Round 1)."""
    report = read_json(prevm_eval_report_path)
    prod = report.get("productionVsAvanzato4p") if isinstance(report, dict) else None
    if not isinstance(prod, dict) or prod.get("elo") is None:
        prod = OFFICIAL_PREVM_BASELINE.get(game, {"elo": 2000, "score": 0.5, "ci95": 0.0, "boards": 0})
    p_elo_ci = (
        pw_ci_to_elo_ci(float(prod["score"]), float(prod["ci95"]))
        if (prod.get("score") is not None and prod.get("ci95") is not None)
        else None
    )
    return {
        "elo": int(prod["elo"]),
        "elo_ci": p_elo_ci,
        "source": "eval",
        "boards": int(prod.get("boards") or 0),
    }


def collect_vs_prevm_rows(
    game: str,
    vs_prod_dir: Optional[Path],
) -> List[Dict[str, Any]]:
    """Raccoglie i confronti h2h 4p diretti contro il Maestro pre-VM (incluso v3 R1)."""
    if vs_prod_dir is None or not vs_prod_dir.is_dir():
        return []
    raw_rows: List[Dict[str, Any]] = []
    v3_file = vs_prod_dir / f"{game}_prevm_v3.json"
    if v3_file.is_file():
        obj = read_json(v3_file)
        if isinstance(obj, dict) and obj.get("score") is not None:
            sc = float(obj["score"])
            ci = float(obj.get("ci95") or 0.0)
            raw_rows.append(
                {
                    "gen": 0,
                    "label": "v3(R1):",
                    "is_baseline": True,
                    "score": sc,
                    "ci95": ci,
                    "elo_delta": pw_to_elo_delta(sc),
                    "h2h_elo_ci": pw_ci_to_elo_ci(sc, ci),
                    "source": "live",
                    "boards": int(obj.get("boards") or 0),
                }
            )
    pat = re.compile(rf"^{re.escape(game)}_prevm_gen(\d+)\.json$")
    gen_entries: List[Tuple[int, Path]] = []
    for p in sorted(vs_prod_dir.iterdir()):
        m = pat.match(p.name)
        if m:
            gen_entries.append((int(m.group(1)), p))
    for gen_num, p in sorted(gen_entries, key=lambda x: x[0]):
        obj = read_json(p)
        if not isinstance(obj, dict) or obj.get("score") is None:
            continue
        sc = float(obj["score"])
        ci = float(obj.get("ci95") or 0.0)
        raw_rows.append(
            {
                "gen": gen_num,
                "label": f"Gen {gen_num:2d}:",
                "is_baseline": False,
                "score": sc,
                "ci95": ci,
                "elo_delta": pw_to_elo_delta(sc),
                "h2h_elo_ci": pw_ci_to_elo_ci(sc, ci),
                "source": "live",
                "boards": int(obj.get("boards") or 0),
            }
        )

    prev_elo: Optional[int] = None
    prev_tag: Optional[str] = None
    for row in raw_rows:
        row["step_delta"] = (row["elo_delta"] - prev_elo) if prev_elo is not None else None
        row["prev_tag"] = prev_tag if prev_elo is not None else None
        prev_elo = row["elo_delta"]
        prev_tag = "v3" if row["is_baseline"] else f"G{row['gen']}"
    return raw_rows


def collect_vs_prevm_6p_rows(
    game: str,
    vs_prod_dir: Optional[Path],
) -> List[Dict[str, Any]]:
    """Raccoglie i confronti h2h 6p diretti contro il Maestro pre-VM (incluso v3 R1)."""
    if vs_prod_dir is None or not vs_prod_dir.is_dir():
        return []
    rows: List[Dict[str, Any]] = []
    v3_file = vs_prod_dir / f"{game}_prevm_6p_v3.json"
    if v3_file.is_file():
        obj = read_json(v3_file)
        if isinstance(obj, dict) and obj.get("score") is not None:
            sc = float(obj["score"])
            ci = float(obj.get("ci95") or 0.0)
            rows.append(
                {
                    "gen": 0,
                    "tag_lbl": "v3",
                    "score": sc,
                    "ci95": ci,
                    "elo_delta": pw_to_elo_delta(sc),
                    "h2h_elo_ci": pw_ci_to_elo_ci(sc, ci),
                    "source": "live",
                    "boards": int(obj.get("boards") or 0),
                }
            )
    pat = re.compile(rf"^{re.escape(game)}_prevm_6p_gen(\d+)\.json$")
    gen_entries: List[Tuple[int, Path]] = []
    for p in sorted(vs_prod_dir.iterdir()):
        m = pat.match(p.name)
        if m:
            gen_entries.append((int(m.group(1)), p))
    for gen_num, p in sorted(gen_entries, key=lambda x: x[0]):
        obj = read_json(p)
        if not isinstance(obj, dict) or obj.get("score") is None:
            continue
        sc = float(obj["score"])
        ci = float(obj.get("ci95") or 0.0)
        rows.append(
            {
                "gen": gen_num,
                "tag_lbl": f"G{gen_num}",
                "score": sc,
                "ci95": ci,
                "elo_delta": pw_to_elo_delta(sc),
                "h2h_elo_ci": pw_ci_to_elo_ci(sc, ci),
                "source": "live",
                "boards": int(obj.get("boards") or 0),
            }
        )
    return rows


def collect_game_latencies(
    game: str,
    eval_report_path: Path,
    vs_prod_dir: Optional[Path],
) -> List[Dict[str, Any]]:
    lats: List[Dict[str, Any]] = []
    if vs_prod_dir is not None and vs_prod_dir.is_dir():
        pat = re.compile(rf"^{re.escape(game)}(?:_prevm)?(?:_6p)?_(?:gen\d+|v3|prod_elo)\.json$")
        for p in sorted(vs_prod_dir.iterdir()):
            if not pat.match(p.name):
                continue
            obj = read_json(p)
            if isinstance(obj, dict) and isinstance(obj.get("latency"), dict):
                lats.append(obj["latency"])
    report = read_json(eval_report_path)
    if isinstance(report, dict):
        prod = report.get("productionVsAvanzato4p")
        if isinstance(prod, dict) and isinstance(prod.get("latency"), dict):
            lats.append(prod["latency"])
        for f in report.get("finalists") or []:
            if not isinstance(f, dict):
                continue
            va = f.get("vsAvanzato4p")
            if isinstance(va, dict) and isinstance(va.get("latency"), dict):
                lats.append(va["latency"])
    return lats


def analyze_eval(
    game: str,
    log_path: Path,
    report_path: Path,
    start_ts: Optional[datetime],
    now_utc: datetime,
    profile: str,
) -> Dict[str, Any]:
    default_sec = DEFAULT_EVAL_SEC.get(profile, DEFAULT_EVAL_SEC["cloud"]).get(game, 900.0)
    report = read_json(report_path)
    if isinstance(report, dict) and report.get("finalists") is not None:
        prod = report.get("productionVsAvanzato4p") or {}
        prod_elo = prod.get("elo")
        best_fin = None
        for f in report.get("finalists") or []:
            if not isinstance(f, dict):
                continue
            h2h4 = (f.get("h2h4p") or {}).get("score", -1)
            if best_fin is None or h2h4 > (best_fin.get("h2h4p") or {}).get("score", -1):
                best_fin = f
        summary = f"prod ELO {prod_elo}" if prod_elo is not None else "completata"
        if best_fin:
            h4 = best_fin.get("h2h4p") or {}
            h6 = best_fin.get("h2h6p") or {}
            va = best_fin.get("vsAvanzato4p") or {}
            summary = (
                f"best gen{best_fin.get('gen')}: h2h4p {h4.get('score', 0):.3f}±{h4.get('ci95', 0):.3f} | "
                f"h2h6p {h6.get('score', 0):.3f} | ELO {va.get('elo', '?')} (prod {prod_elo})"
            )
        return {
            "game": game,
            "state": "done",
            "pct": 100.0,
            "eta_sec": 0.0,
            "total_est_sec": default_sec,
            "summary": summary,
        }

    text = read_text(log_path)
    if not text.strip():
        return {
            "game": game,
            "state": "pending",
            "pct": 0.0,
            "eta_sec": default_sec,
            "total_est_sec": default_sec,
            "summary": "in attesa",
        }

    n_screen_total = 11
    n_screen_done = 0
    prod_done = False
    n_full_done = 0
    cur_full_gen: Optional[str] = None
    last_prod_elo: Optional[str] = None

    for line in text.splitlines():
        m = EVAL_SCREEN_HDR_RE.search(line)
        if m:
            n_screen_total = max(1, int(m.group(1)))
        elif EVAL_SCREEN_ROW_RE.search(line):
            n_screen_done += 1
        elif EVAL_PROD_ROW_RE.search(line):
            prod_done = True
            last_prod_elo = EVAL_PROD_ROW_RE.search(line).group(3)  # type: ignore
        elif EVAL_FULL_HDR_RE.search(line):
            cur_full_gen = EVAL_FULL_HDR_RE.search(line).group(1)  # type: ignore
        elif EVAL_FULL_ROW_RE.search(line):
            n_full_done += 1
            cur_full_gen = None

    expected_finalists = min(3, n_screen_total)
    w_total = n_screen_total * 1.0 + 1.7 + expected_finalists * 7.0
    w_done = n_screen_done * 1.0 + (1.7 if prod_done else 0.0) + n_full_done * 7.0
    frac = max(0.02, min(0.99, w_done / max(1.0, w_total)))

    eta_sec = default_sec * (1.0 - frac)
    total_est = default_sec
    if start_ts is not None and (n_screen_done + (1 if prod_done else 0) + n_full_done) >= 2:
        elapsed = max(1.0, (now_utc - start_ts).total_seconds())
        total_est = elapsed / frac
        eta_sec = max(0.0, total_est - elapsed)

    if n_full_done > 0 or cur_full_gen is not None:
        step = f"finalisti {n_full_done}/{expected_finalists}"
        if cur_full_gen is not None:
            step += f" (gen{cur_full_gen})"
    elif prod_done:
        step = f"baseline prod ELO {last_prod_elo}"
    else:
        step = f"screening {n_screen_done}/{n_screen_total}"

    return {
        "game": game,
        "state": "running",
        "pct": frac * 100.0,
        "eta_sec": eta_sec,
        "total_est_sec": total_est,
        "summary": step,
    }


def analyze_tuning(
    game: str,
    log_path: Path,
    report_path: Path,
    start_ts: Optional[datetime],
    now_utc: datetime,
    profile: str,
) -> Dict[str, Any]:
    default_sec = DEFAULT_TUNING_SEC.get(profile, DEFAULT_TUNING_SEC["cloud"]).get(game, 600.0)
    report = read_json(report_path)
    if isinstance(report, dict) and report.get("bestPreset"):
        r4 = report.get("bestResult4p") or {}
        r6 = report.get("bestResult6p") or {}
        summary = f"best {report['bestPreset']}: 4p ELO {r4.get('elo', '?')} | 6p ELO {r6.get('elo', '?')}"
        return {
            "game": game,
            "state": "done",
            "pct": 100.0,
            "eta_sec": 0.0,
            "total_est_sec": default_sec,
            "summary": summary,
        }

    text = read_text(log_path)
    if not text.strip():
        return {
            "game": game,
            "state": "pending",
            "pct": 0.0,
            "eta_sec": default_sec,
            "total_est_sec": default_sec,
            "summary": "in attesa",
        }

    n_screen = 0
    n_final = 0
    oracle_running = False
    for line in text.splitlines():
        if "[screen]" in line:
            n_screen += 1
        elif "[final]" in line:
            n_final += 1
        elif "Running offline oracle" in line:
            oracle_running = True
    exp_screen = 2 if profile == "smoke" else 10
    exp_final = 2 if profile == "smoke" else 4
    w_total = exp_screen + exp_final * 2 + (2 if game == "tressette" else 0)
    w_done = n_screen + n_final * 2 + (1 if oracle_running else 0)
    frac = max(0.05, min(0.99, w_done / max(1, w_total)))
    eta_sec = default_sec * (1.0 - frac)
    total_est = default_sec
    if start_ts is not None and w_done >= 2:
        elapsed = max(1.0, (now_utc - start_ts).total_seconds())
        total_est = elapsed / frac
        eta_sec = max(0.0, total_est - elapsed)
    summary = (
        "oracolo offline"
        if oracle_running
        else f"finalisti {n_final}/{exp_final}"
        if n_final > 0
        else f"screening {n_screen}/{exp_screen}"
    )
    return {
        "game": game,
        "state": "running",
        "pct": frac * 100.0,
        "eta_sec": eta_sec,
        "total_est_sec": total_est,
        "summary": summary,
    }


def analyze_calib(
    game: str,
    log_path: Path,
    report_path: Path,
    start_ts: Optional[datetime],
    now_utc: datetime,
    profile: str,
) -> Dict[str, Any]:
    default_sec = DEFAULT_CALIB_SEC.get(profile, DEFAULT_CALIB_SEC["cloud"]).get(game, 540.0)
    report = read_json(report_path)
    if isinstance(report, dict) and report.get("chainedEloEstimate"):
        est = report["chainedEloEstimate"]
        m_prod = None
        m_v2 = None
        for row in report.get("ladder") or []:
            if not isinstance(row, dict):
                continue
            lbl = str(row.get("label", ""))
            if lbl == "maestro_prod_vs_difficile_4p":
                m_prod = row.get("elo")
            elif lbl.startswith("maestro_v2_") and lbl.endswith("_4p"):
                m_v2 = row.get("elo")
        parts = [f"P {est.get('principiante')}", f"I {est.get('intermedio')}", f"A {est.get('difficile')}"]
        if m_prod is not None:
            parts.append(f"M-prod {m_prod}")
        if m_v2 is not None:
            parts.append(f"M-v2 {m_v2}")
        return {
            "game": game,
            "state": "done",
            "pct": 100.0,
            "eta_sec": 0.0,
            "total_est_sec": default_sec,
            "summary": "ELO " + " | ".join(parts),
        }

    text = read_text(log_path)
    if not text.strip():
        return {
            "game": game,
            "state": "pending",
            "pct": 0.0,
            "eta_sec": default_sec,
            "total_est_sec": default_sec,
            "summary": "in attesa",
        }

    ladder_done = 0
    pers_done = 0
    cand_tag = None
    for line in text.splitlines():
        hm = CALIB_HDR_RE.search(line)
        if hm:
            cand_tag = hm.group(2)
        if CALIB_LADDER_RE.search(line):
            ladder_done += 1
        elif CALIB_PERS_RE.search(line):
            pers_done += 1

    expected_ladder = 7 if (cand_tag and cand_tag != "none") else 5
    expected_pers = 1 if profile == "smoke" else 18
    total_steps = expected_ladder + expected_pers
    done_steps = ladder_done + pers_done
    frac = max(0.02, min(0.99, done_steps / max(1, total_steps)))

    eta_sec = default_sec * (1.0 - frac)
    total_est = default_sec
    if start_ts is not None and done_steps >= 2:
        elapsed = max(1.0, (now_utc - start_ts).total_seconds())
        total_est = elapsed / frac
        eta_sec = max(0.0, total_est - elapsed)

    if pers_done > 0:
        summary = f"personalità {pers_done}/{expected_pers}"
    else:
        summary = f"ladder ELO {ladder_done}/{expected_ladder}"

    return {
        "game": game,
        "state": "running",
        "pct": frac * 100.0,
        "eta_sec": eta_sec,
        "total_est_sec": total_est,
        "summary": summary,
    }


def render_comparison_block(
    lines: List[str],
    rows: List[Dict[str, Any]],
    rows_6p: List[Dict[str, Any]],
    base_elo_info: Optional[Dict[str, Any]],
    title_opp: str,
    delta_label: str,
    label_6p: str,
    pal: Palette,
) -> None:
    if not rows and not base_elo_info and not rows_6p:
        return

    base_ci_txt = (
        f" ±{base_elo_info['elo_ci']}"
        if (base_elo_info and base_elo_info.get("elo_ci"))
        else ""
    )
    if base_elo_info and base_elo_info["source"] == "eval":
        hdr_txt = f"{title_opp} ({base_elo_info['elo']}{base_ci_txt} ELO ufficiale, Avanzato=2000):"
    elif base_elo_info:
        b_txt = f" {base_elo_info['boards']}b" if base_elo_info.get("boards") else ""
        hdr_txt = f"{title_opp} (~{base_elo_info['elo']}{base_ci_txt} ELO, stima live{b_txt}, Avanzato=2000):"
    else:
        hdr_txt = f"{title_opp} (4p testa-a-testa, parità = 50.0% / +0 ELO):"
    lines.append(f"           {pal.bold(hdr_txt)}")

    if rows:
        def _row_abs_elo_ci(row: Dict[str, Any]) -> Optional[int]:
            if row.get("elo") is not None:
                return row.get("elo_ci")
            if base_elo_info:
                h2h_ci = row.get("h2h_elo_ci")
                base_ci = base_elo_info.get("elo_ci")
                if base_ci and h2h_ci:
                    return int(round(math.hypot(base_ci, h2h_ci)))
                return h2h_ci or base_ci
            return row.get("h2h_elo_ci")

        cand_rows = [r for r in rows if not r.get("is_baseline")]
        best_row = (
            max(
                cand_rows,
                key=lambda r: (
                    r["elo"]
                    if r.get("elo") is not None
                    else ((base_elo_info["elo"] + r["elo_delta"]) if base_elo_info else r["elo_delta"])
                ),
            )
            if cand_rows
            else None
        )

        formatted_rows: List[Tuple[Dict[str, Any], str, str, str, str]] = []
        for r in rows:
            if r["source"] == "live":
                b = r.get("boards")
                tag = f"live {b}b" if b else "live"
            elif r["source"] == "screen":
                tag = "eval screen"
            else:
                tag = "eval finale"

            score_pct_raw = f"{r['score'] * 100:4.1f}%"
            abs_ci = _row_abs_elo_ci(r)
            ci_s = f" ±{abs_ci}" if abs_ci is not None else ""
            if r.get("elo") is not None:
                elo_raw = f"{r['elo']}{ci_s} ELO"
            elif base_elo_info:
                elo_raw = f"~{base_elo_info['elo'] + r['elo_delta']}{ci_s} ELO"
            else:
                elo_raw = f"{r['elo_delta']:+d}{ci_s} ELO"

            prev_tag = r.get("prev_tag")
            if prev_tag is None and r.get("prev_gen") is not None:
                prev_tag = f"G{r['prev_gen']}"

            if base_elo_info:
                deltas = [f"{r['elo_delta']:+d} vs {delta_label}"]
                if r.get("step_delta") is not None and prev_tag is not None:
                    deltas.append(f"{r['step_delta']:+d} vs {prev_tag}")
                delta_raw = f" ({', '.join(deltas)})"
            elif r.get("step_delta") is not None and prev_tag is not None:
                delta_raw = f" ({r['step_delta']:+d} vs {prev_tag})"
            else:
                delta_raw = ""

            row_lbl = r.get("label") or f"Gen {r['gen']:2d}:"
            elo_delta_col = f"{elo_raw}{delta_raw}"
            formatted_rows.append((r, row_lbl, tag, score_pct_raw, elo_delta_col))

        col_w = max(28, max(len(item[4]) for item in formatted_rows))
        for r, row_lbl, tag, score_pct_raw, elo_delta_col in formatted_rows:
            bar_s = diverging_bar(r["score"], pal)
            is_best = best_row is not None and not r.get("is_baseline") and r["gen"] == best_row["gen"]
            rest_txt = (
                f"{score_pct_raw} (±{r['ci95'] * 100:.1f}%)  "
                f"{elo_delta_col:<{col_w}} [{tag}]"
            )
            if is_best:
                row_lbl = pal.bold(row_lbl)
                rest_txt = pal.bold(rest_txt)
            lines.append(f"             {row_lbl} {bar_s} {rest_txt}")

        if best_row is not None:
            best_abs_ci = _row_abs_elo_ci(best_row)
            best_ci_s = f" ±{best_abs_ci}" if best_abs_ci is not None else ""
            if best_row.get("elo") is not None:
                best_elo_str = f"{best_row['elo']}{best_ci_s} ELO"
            elif base_elo_info:
                best_elo_str = f"~{base_elo_info['elo'] + best_row['elo_delta']}{best_ci_s} ELO"
            else:
                best_elo_str = f"{best_row['elo_delta']:+d}{best_ci_s} ELO"

            if base_elo_info:
                pre_prefix = "" if base_elo_info["source"] == "eval" else "~"
                h2h_ci_s = f" ±{best_row['h2h_elo_ci']}" if best_row.get("h2h_elo_ci") else ""
                best_summary = (
                    f"Gen {best_row['gen']} ({best_elo_str}, "
                    f"{best_row['elo_delta']:+d}{h2h_ci_s} vs {delta_label} {pre_prefix}{base_elo_info['elo']})"
                )
            else:
                best_summary = (
                    f"Gen {best_row['gen']} ({best_elo_str}, "
                    f"{best_row['score'] * 100:.1f}% ± {best_row['ci95'] * 100:.1f}%)"
                )
            best_col = pal.bold_green(best_summary) if best_row["elo_delta"] >= 0 else pal.bold_red(best_summary)
            lines.append(f"             Migliore: {best_col}")

    if rows_6p:
        parts6 = []
        for r6 in rows_6p:
            b6 = f" {r6['boards']}b" if r6.get("boards") else ""
            tag6 = f"live{b6}" if r6["source"] == "live" else "eval"
            sc6 = f"{r6['score'] * 100:.1f}%"
            ci6 = f" ±{r6['h2h_elo_ci']}" if r6.get("h2h_elo_ci") else ""
            lbl6 = r6.get("tag_lbl") or f"G{r6['gen']}"
            parts6.append(f"{lbl6} {sc6} (±{r6['ci95'] * 100:.1f}%, {r6['elo_delta']:+d}{ci6} ELO) [{tag6}]")
        lines.append(f"             {label_6p}: {' | '.join(parts6)}")


def render_dashboard(
    data_dir: Path,
    now_utc: datetime,
    vs_prod_dir: Optional[Path] = None,
    use_color: bool = False,
    run_id: str = "",
) -> str:
    pal = Palette(use_color)
    dual_mode = bool(run_id.strip())
    pipeline_done_txt = read_text(data_dir / "pipeline_done.txt").strip()
    pipeline_done = bool(pipeline_done_txt)

    vm = parse_vm_info(data_dir / "vms.json", now_utc)
    mlog = parse_maestro_log(data_dir / "maestro.log")

    # Sync freshness from GCS metadata
    meta_candidates: List[datetime] = []
    for meta_name in ("maestro_log_meta.json", "tressette_train_meta.json", "bisca_train_meta.json"):
        dt = extract_updated_ts(data_dir / meta_name)
        if dt is not None:
            meta_candidates.append(dt)
    last_sync_dt = max(meta_candidates) if meta_candidates else None
    sync_age_sec = (
        max(0.0, (now_utc - last_sync_dt).total_seconds()) if last_sync_dt is not None else None
    )

    games_info: Dict[str, Dict[str, Any]] = {}
    eval_info: Dict[str, Dict[str, Any]] = {}
    tuning_info: Dict[str, Dict[str, Any]] = {}
    calib_info: Dict[str, Dict[str, Any]] = {}
    vs_prod_info: Dict[str, Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]] = {}
    vs_prod_6p_info: Dict[str, List[Dict[str, Any]]] = {}
    vs_prevm_info: Dict[str, List[Dict[str, Any]]] = {}
    vs_prevm_6p_info: Dict[str, List[Dict[str, Any]]] = {}
    prevm_base_info: Dict[str, Dict[str, Any]] = {}
    lat_info: Dict[str, Optional[Dict[str, Any]]] = {}

    ref_now = last_sync_dt if (not vm["running"] and last_sync_dt is not None) else now_utc

    for g in ("tressette", "bisca"):
        parsed_t = parse_train_log(g, data_dir / f"{g}_train.log", data_dir / f"{g}_state.json")
        t_meta = extract_updated_ts(data_dir / f"{g}_train_meta.json")
        game_sync_age = (
            max(0.0, (now_utc - t_meta).total_seconds()) if t_meta is not None else sync_age_sec
        )
        games_info[g] = analyze_game_training(
            game=g,
            parsed=parsed_t,
            shards_path=data_dir / f"{g}_shards.txt",
            train_start_ts=mlog["start_ts"].get(f"train_{g}"),
            train_meta_ts=t_meta,
            now_utc=now_utc,
            vm_running=vm["running"],
            resumed_vm=mlog["resumed_vm"],
            sync_age_sec=game_sync_age,
        )
        prof = parsed_t["profile"]
        eval_info[g] = analyze_eval(
            g,
            data_dir / f"{g}_eval.log",
            data_dir / f"{g}_eval_report.json",
            mlog["start_ts"].get(f"eval_{g}"),
            ref_now,
            prof,
        )
        tuning_info[g] = analyze_tuning(
            g,
            data_dir / f"{g}_tune.log",
            data_dir / f"{g}_tune.json",
            mlog["start_ts"].get(f"tuning_{g}"),
            ref_now,
            prof,
        )
        calib_info[g] = analyze_calib(
            g,
            data_dir / f"{g}_calib.log",
            data_dir / f"{g}_calib_report.json",
            mlog["start_ts"].get(f"calib_{g}"),
            ref_now,
            prof,
        )
        vs_prod_info[g] = collect_vs_prod_rows(
            g,
            data_dir / f"{g}_eval.log",
            data_dir / f"{g}_eval_report.json",
            vs_prod_dir,
        )
        vs_prod_6p_info[g] = collect_vs_prod_6p_rows(
            g,
            data_dir / f"{g}_eval.log",
            data_dir / f"{g}_eval_report.json",
            vs_prod_dir,
        )
        if dual_mode:
            prevm_base_info[g] = get_prevm_baseline_info(
                g, data_dir / f"{g}_prevm_eval_report.json"
            )
            vs_prevm_info[g] = collect_vs_prevm_rows(g, vs_prod_dir)
            vs_prevm_6p_info[g] = collect_vs_prevm_6p_rows(g, vs_prod_dir)
        lat_info[g] = evaluate_server_latency(
            collect_game_latencies(g, data_dir / f"{g}_eval_report.json", vs_prod_dir)
        )

    # Combine global progress & ETA
    gt = games_info["tressette"]
    gb = games_info["bisca"]
    train_both_done = gt["done"] and gb["done"]
    eval_both_done = eval_info["tressette"]["state"] == "done" and eval_info["bisca"]["state"] == "done"
    tuning_both_done = tuning_info["tressette"]["state"] == "done" and tuning_info["bisca"]["state"] == "done"
    calib_both_done = calib_info["tressette"]["state"] == "done" and calib_info["bisca"]["state"] == "done"

    if pipeline_done:
        current_phase_label = "Completata"
    elif any(c["state"] == "running" for c in calib_info.values()) or tuning_both_done:
        current_phase_label = "Calibrazione ELO e personalità"
    elif any(t["state"] == "running" for t in tuning_info.values()) or eval_both_done:
        current_phase_label = "Auto-tuning parametri"
    elif any(e["state"] == "running" for e in eval_info.values()) or train_both_done:
        current_phase_label = "Evaluation candidati"
    elif gt["started"] or gb["started"]:
        current_phase_label = "Training parallelo"
    else:
        current_phase_label = "Avvio VM / setup"

    eval_rem = sum(e["eta_sec"] for e in eval_info.values())
    tuning_rem = sum(t["eta_sec"] for t in tuning_info.values())
    calib_rem = sum(c["eta_sec"] for c in calib_info.values())
    eval_pct = (eval_info["tressette"]["pct"] + eval_info["bisca"]["pct"]) / 2.0
    tuning_pct = (tuning_info["tressette"]["pct"] + tuning_info["bisca"]["pct"]) / 2.0
    calib_pct = (calib_info["tressette"]["pct"] + calib_info["bisca"]["pct"]) / 2.0
    train_pct_avg = (gt["pct"] + gb["pct"]) / 2.0

    train_rem: Optional[float] = None
    train_rem_provisional = False
    train_rem_lower_bound = False
    if train_both_done:
        train_rem = 0.0
    elif gt["eta_sec"] is not None and gb["eta_sec"] is not None:
        train_rem = max(gt["eta_sec"], gb["eta_sec"])
        train_rem_provisional = gt["provisional"] or gb["provisional"]
    elif gt["eta_sec"] is not None or gb["eta_sec"] is not None:
        train_rem = gt["eta_sec"] if gt["eta_sec"] is not None else gb["eta_sec"]
        train_rem_provisional = True
        train_rem_lower_bound = True

    if pipeline_done:
        global_pct = 100.0
        total_rem: Optional[float] = 0.0
    elif train_rem is not None and not train_rem_lower_bound:
        total_rem = train_rem + eval_rem + tuning_rem + calib_rem
        eval_tot = sum(e["total_est_sec"] for e in eval_info.values())
        tuning_tot = sum(t["total_est_sec"] for t in tuning_info.values())
        calib_tot = sum(c["total_est_sec"] for c in calib_info.values())
        has_real_train_tot = (
            gt["total_est_sec"] is not None
            and gb["total_est_sec"] is not None
            and max(gt["total_est_sec"], gb["total_est_sec"]) > 60.0
        )
        if has_real_train_tot:
            # Wall-clock bottleneck progress for parallel training
            train_wall_total = max(gt["total_est_sec"], gb["total_est_sec"])
            train_wall_rem = 0.0 if train_both_done else max(gt["eta_sec"], gb["eta_sec"])
            train_wall_done = max(0.0, train_wall_total - train_wall_rem)
            eval_done = sum((e["pct"] / 100.0) * e["total_est_sec"] for e in eval_info.values())
            tuning_done = sum((t["pct"] / 100.0) * t["total_est_sec"] for t in tuning_info.values())
            calib_done = sum((c["pct"] / 100.0) * c["total_est_sec"] for c in calib_info.values())
            grand_tot = train_wall_total + eval_tot + tuning_tot + calib_tot
            global_pct = (train_wall_done + eval_done + tuning_done + calib_done) / grand_tot * 100.0
        else:
            global_pct = 0.85 * train_pct_avg + 0.06 * eval_pct + 0.05 * tuning_pct + 0.04 * calib_pct
        global_pct = max(0.0, min(99.5, global_pct))
    else:
        total_rem = (train_rem + eval_rem + tuning_rem + calib_rem) if train_rem is not None else None
        global_pct = max(
            0.0,
            min(99.0, 0.85 * train_pct_avg + 0.06 * eval_pct + 0.05 * tuning_pct + 0.04 * calib_pct),
        )

    tz = italy_tz()
    now_str = now_utc.astimezone(tz).strftime("%H:%M")

    lines: List[str] = []
    sep = "─" * 62 if can_utf8_bars() else "-" * 62
    lines.append(sep)
    lines.append(pal.bold(f"  BISCAHUB MAESTRO · STATO PIPELINE ({now_str} IT)"))
    lines.append(sep)

    # 1. VM & cost header
    if vm["active"]:
        spot_tag = " Spot" if vm["is_spot"] else ""
        st_txt = pal.bold_green(vm["status"]) if vm["running"] else pal.yellow(vm["status"])
        lines.append(
            f"VM:        {st_txt} ({vm['machine']}{spot_tag}, {vm['zone']})"
        )
        if vm["uptime_sec"] is not None:
            up_str = fmt_dur(vm["uptime_sec"])
            if vm["max_run_sec"]:
                up_str += f" / max {fmt_dur(vm['max_run_sec'])}"
            sync_str = f"{fmt_dur(sync_age_sec)} fa" if sync_age_sec is not None else "n/d"
            lines.append(f"Uptime:    {up_str}   |   Ultimo sync: {sync_str}")
        if vm["cost_so_far"] is not None:
            cost_line = f"Costo:     ~{fmt_eur(vm['cost_so_far'])} finora ({fmt_eur(vm['rate_eur_h'])}/h)"
            if total_rem is not None and not pipeline_done and not train_rem_lower_bound:
                est_final = vm["cost_so_far"] + (total_rem / 3600.0) * vm["rate_eur_h"]
                cost_line += f" · stimati ~{fmt_eur(est_final)} totali"
            lines.append(cost_line)
        if (
            vm["running"]
            and vm["uptime_sec"] is not None
            and vm["uptime_sec"] > 480
            and sync_age_sec is not None
            and sync_age_sec > 720
        ):
            lines.append(
                f"Nota:      nessun sync GCS da {fmt_dur(sync_age_sec)} (atteso ogni 5m)."
            )
    else:
        if pipeline_done:
            done_dt = parse_iso(pipeline_done_txt)
            done_disp = (
                done_dt.astimezone(tz).strftime("%d/%m %H:%M IT")
                if done_dt
                else pipeline_done_txt
            )
            lines.append(f"VM:        {pal.green('chiusa (auto-eliminata)')} · PIPELINE_DONE {done_disp}")
        else:
            lines.append(f"VM:        {pal.bold_red('NON ATTIVA')} (nessuna istanza su biscahub-training)")

    # 2. Global progress
    lines.append("")
    lines.append(
        f"{pal.bold('PIPELINE')}   [{progress_bar(global_pct, pal=pal)}]  {global_pct:5.1f}%  · {current_phase_label}"
    )
    if pipeline_done:
        lines.append("ETA:       completata!")
    elif total_rem is None:
        lines.append("ETA:       in calcolo (attesa prime epoche completate)")
    else:
        approx = "≥" if train_rem_lower_bound else "~"
        clock = fmt_eta_clock(now_utc, total_rem)
        prov_note = " (provvisoria)" if train_rem_provisional else ""
        lines.append(f"ETA:       {approx}{fmt_dur(total_rem)}  (fine stimata: {clock}){prov_note}")

    # 3. Per-game training & gen-by-gen comparisons
    lines.append("")
    for g in ("tressette", "bisca"):
        info = games_info[g]
        lbl = GAME_LABELS[g].upper().ljust(10)
        lines.append(
            f"{pal.bold(lbl)} [{progress_bar(info['pct'], pal=pal)}]  {info['pct']:5.1f}%  · {info['status_line']}"
        )
        if info["done"]:
            lines.append("           Training completato")
        elif info["started"]:
            if info["eta_sec"] is not None:
                prov = " (stima iniziale)" if info["provisional"] else ""
                lines.append(f"           ETA training: ~{fmt_dur(info['eta_sec'])}{prov}")
            else:
                lines.append(f"           ETA training: {info.get('eta_hint', 'in calcolo')}")
        if info.get("history_sections"):
            for sec_title, sec_lines in info["history_sections"]:
                lines.append(f"           {pal.bold(sec_title + ':')}")
                for hl in sec_lines:
                    lines.append(f"             {hl}")
        elif info["metrics_line"]:
            lines.append(f"           Metriche: {info['metrics_line']}")

        vp_rows, prod_elo_info = vs_prod_info[g]
        vp6_rows = vs_prod_6p_info[g]
        lat_verdict = lat_info[g]
        if dual_mode:
            if vp_rows or prod_elo_info or vp6_rows:
                render_comparison_block(
                    lines=lines,
                    rows=vp_rows,
                    rows_6p=vp6_rows,
                    base_elo_info=prod_elo_info,
                    title_opp="vs Maestro v3 (R1)",
                    delta_label="v3",
                    label_6p="6p vs v3",
                    pal=pal,
                )
            pvm_rows = vs_prevm_info.get(g) or []
            pvm6_rows = vs_prevm_6p_info.get(g) or []
            pvm_base = prevm_base_info.get(g)
            if pvm_rows or pvm6_rows:
                render_comparison_block(
                    lines=lines,
                    rows=pvm_rows,
                    rows_6p=pvm6_rows,
                    base_elo_info=pvm_base,
                    title_opp="vs Maestro pre-VM",
                    delta_label="pre-VM",
                    label_6p="6p vs pre-VM",
                    pal=pal,
                )
            elif pvm_base is not None:
                eval_rep = read_json(data_dir / f"{g}_eval_report.json")
                if isinstance(eval_rep, dict):
                    fb_parts: List[str] = []
                    prevm_elo_val = int(pvm_base["elo"])
                    prod_ev = eval_rep.get("productionVsAvanzato4p")
                    if isinstance(prod_ev, dict) and prod_ev.get("elo") is not None:
                        pe = int(prod_ev["elo"])
                        fb_parts.append(f"v3(R1) {pe} ({pe - prevm_elo_val:+d})")
                    for fin in eval_rep.get("finalists") or []:
                        if not isinstance(fin, dict) or fin.get("gen") is None:
                            continue
                        va_ev = fin.get("vsAvanzato4p")
                        if isinstance(va_ev, dict) and va_ev.get("elo") is not None:
                            fe = int(va_ev["elo"])
                            fb_parts.append(f"Gen {fin['gen']} {fe} ({fe - prevm_elo_val:+d})")
                    if fb_parts:
                        p_ci_txt = f" ±{pvm_base['elo_ci']}" if pvm_base.get("elo_ci") else ""
                        lines.append(
                            f"           {pal.bold(f'vs Maestro pre-VM ({prevm_elo_val}{p_ci_txt} ELO ufficiale, Avanzato=2000):')}"
                        )
                        lines.append(f"             {' | '.join(fb_parts)} [da eval ELO]")
        else:
            render_comparison_block(
                lines=lines,
                rows=vp_rows,
                rows_6p=vp6_rows,
                base_elo_info=prod_elo_info,
                title_opp="vs Maestro pre-VM",
                delta_label="pre-VM",
                label_6p="6p vs pre-VM",
                pal=pal,
            )

        if lat_verdict is not None:
            lines.append(f"             Tempi server: {format_server_latency(lat_verdict, pal)}")

    # 4. Evaluation & Calibration (mostrate solo quando avviate o completate)
    any_eval_active = any(eval_info[g]["state"] != "pending" for g in ("tressette", "bisca"))
    any_tuning_active = any(tuning_info[g]["state"] != "pending" for g in ("tressette", "bisca"))
    any_calib_active = any(calib_info[g]["state"] != "pending" for g in ("tressette", "bisca"))
    if any_eval_active or any_tuning_active or any_calib_active:
        lines.append("")
        lines.append(pal.bold("FASI SUCCESSIVE"))
        if any_eval_active:
            eval_parts = []
            for g in ("tressette", "bisca"):
                e = eval_info[g]
                if e["state"] == "done":
                    eval_parts.append(f"{GAME_LABELS[g]} OK ({e['summary']})")
                elif e["state"] == "running":
                    eval_parts.append(
                        f"{GAME_LABELS[g]} {e['pct']:.0f}% · {e['summary']} (ETA ~{fmt_dur(e['eta_sec'])})"
                    )
                else:
                    eval_parts.append(f"{GAME_LABELS[g]} in attesa (~{fmt_dur(e['eta_sec'])})")
            lines.append(f"  Evaluation:   {' | '.join(eval_parts)}")
        if any_tuning_active:
            tune_parts = []
            for g in ("tressette", "bisca"):
                t = tuning_info[g]
                if t["state"] == "done":
                    tune_parts.append(f"{GAME_LABELS[g]} OK ({t['summary']})")
                elif t["state"] == "running":
                    tune_parts.append(
                        f"{GAME_LABELS[g]} {t['pct']:.0f}% · {t['summary']} (ETA ~{fmt_dur(t['eta_sec'])})"
                    )
                else:
                    tune_parts.append(f"{GAME_LABELS[g]} in attesa (~{fmt_dur(t['eta_sec'])})")
            lines.append(f"  Tuning:       {' | '.join(tune_parts)}")
        if any_calib_active:
            calib_parts = []
            for g in ("tressette", "bisca"):
                c = calib_info[g]
                if c["state"] == "done":
                    calib_parts.append(f"{GAME_LABELS[g]} OK ({c['summary']})")
                elif c["state"] == "running":
                    calib_parts.append(
                        f"{GAME_LABELS[g]} {c['pct']:.0f}% · {c['summary']} (ETA ~{fmt_dur(c['eta_sec'])})"
                    )
                else:
                    calib_parts.append(f"{GAME_LABELS[g]} in attesa (~{fmt_dur(c['eta_sec'])})")
            lines.append(f"  Calibrazione: {' | '.join(calib_parts)}")

    # 5. Automated Final Verdict (when eval reports are available)
    verdict_lines: List[str] = []
    for g in ("tressette", "bisca"):
        rep = read_json(data_dir / f"{g}_eval_report.json")
        if not isinstance(rep, dict) or not rep.get("finalists"):
            continue
        best_fin = None
        for f in rep["finalists"]:
            if not isinstance(f, dict):
                continue
            sc = (f.get("h2h4p") or {}).get("score", -1)
            if best_fin is None or sc > (best_fin.get("h2h4p") or {}).get("score", -1):
                best_fin = f
        if best_fin is None:
            continue
        h4 = best_fin.get("h2h4p") or {}
        h6 = best_fin.get("h2h6p") or {}
        va = best_fin.get("vsAvanzato4p") or {}
        prod = rep.get("productionVsAvanzato4p") or {}

        s4 = float(h4.get("score") or 0.0)
        c4 = float(h4.get("ci95") or 0.0)
        s6 = float(h6.get("score") or 0.5)
        c6 = float(h6.get("ci95") or 0.0)
        lat_v = evaluate_server_latency(collect_game_latencies(g, data_dir / f"{g}_eval_report.json", vs_prod_dir))
        lat_ok = lat_v is None or lat_v["level"] == "ok"
        lat_bad = lat_v is not None and lat_v["level"] == "bad"
        sig_4p = (s4 - c4) > 0.50
        ok_6p = (s6 + c6) >= 0.495

        if lat_bad or (s4 + c4) < 0.50:
            badge = pal.bold_red("NON PROMOSSO")
        elif sig_4p and ok_6p and lat_ok:
            badge = pal.bold_green("PROMOSSO")
        else:
            badge = pal.bold_yellow("DA VERIFICARE")

        elo_part = ""
        if prod.get("elo") is not None and va.get("elo") is not None:
            va_ci = (
                pw_ci_to_elo_ci(float(va["score"]), float(va["ci95"]))
                if (va.get("score") is not None and va.get("ci95") is not None)
                else None
            )
            va_ci_s = f" ±{va_ci}" if va_ci is not None else ""
            if dual_mode and g in prevm_base_info:
                prevm_elo = int(prevm_base_info[g]["elo"])
                p_e = int(prod["elo"])
                v_e = int(va["elo"])
                elo_part = (
                    f" | ELO pre-VM {prevm_elo} → v3 {p_e} → {v_e}{va_ci_s} "
                    f"({v_e - prevm_elo:+d} vs pre-VM, {v_e - p_e:+d} vs v3)"
                )
            else:
                elo_part = f" | ELO {prod['elo']} → {va['elo']}{va_ci_s}"
        lat_part = f" | tempi server: {format_server_latency(lat_v, pal)}" if lat_v is not None else ""
        verdict_lines.append(
            f"  {GAME_LABELS[g].ljust(10)} {badge} · Gen {best_fin.get('gen')} "
            f"(4p {s4 * 100:.1f}% ±{c4 * 100:.1f}%, 6p {s6 * 100:.1f}%){elo_part}{lat_part}"
        )

        trep = read_json(data_dir / f"{g}_tune.json")
        if isinstance(trep, dict) and trep.get("bestPreset"):
            r4t = trep.get("bestResult4p") or {}
            r6t = trep.get("bestResult6p") or {}
            tline = (
                f"             Tuning ({trep['bestPreset']}): "
                f"4p {r4t.get('elo', '?')} ELO | 6p {r6t.get('elo', '?')} ELO"
            )
            if g == "tressette":
                orep = read_json(data_dir / "tressette_oracle.json")
                if isinstance(orep, dict) and orep.get("elo") is not None:
                    tline += f" | Oracolo teorico: {orep['elo']} ELO"
            verdict_lines.append(tline)

        crep = read_json(data_dir / f"{g}_calib_report.json")
        if isinstance(crep, dict) and isinstance(crep.get("chainedEloEstimate"), dict):
            est = crep["chainedEloEstimate"]
            def fmt_target(name: str, val: Any, target: int) -> str:
                if val is None:
                    return f"{name} n/d"
                v = int(val)
                d = v - target
                return f"{name} {v} ({d:+d} vs {target})"
            verdict_lines.append(
                f"             Calibrazione: {fmt_target('Principiante', est.get('principiante'), 1000)} | "
                f"{fmt_target('Intermedio', est.get('intermedio'), 1500)} | Avanzato 2000"
            )

    if verdict_lines:
        lines.append("")
        lines.append(pal.bold("VERDETTO FINALE"))
        lines.extend(verdict_lines)

    # 6. Actionable footer banner
    if pipeline_done:
        lines.append("")
        lines.append(sep)
        lines.append(pal.bold("  PIPELINE COMPLETATA! Per scaricare report e pesi esegui:"))
        lines.append("  bash scripts/cloud/shareResults.sh")
        lines.append(sep)
    elif not vm["active"]:
        lines.append("")
        lines.append(sep)
        if mlog["fatal_error"]:
            lines.append(pal.bold_red("  ATTENZIONE: la VM si è fermata per ERRORE FATALE."))
            for err_l in mlog["error_lines"][:3]:
                lines.append(f"    {err_l}")
            lines.append("  Controlla il dettaglio con: bash scripts/cloud/maestroStatus.sh --raw")
        else:
            lines.append(pal.bold_yellow("  ATTENZIONE: VM assente prima di PIPELINE_DONE"))
            lines.append("  (probabile preemption Spot o limite maxRunDuration raggiunto).")
            lines.append("  I checkpoint sono al sicuro su GCS. Per riprendere esegui:")
            lines.append("  bash scripts/cloud/launchMaestroVm.sh")
        lines.append(sep)
    else:
        lines.append(sep)

    return "\n".join(lines)


def main(argv: List[str]) -> int:
    if len(argv) >= 3 and argv[0] == "--merge-bench":
        target_p = Path(argv[1])
        new_p = Path(argv[2])
        seed_s = argv[3] if len(argv) >= 4 else None
        return merge_bench_files(target_p, new_p, seed_s)

    data_dir: Optional[Path] = None
    now_override: Optional[datetime] = None
    vs_prod_dir: Optional[Path] = None
    color_mode: Optional[bool] = None
    run_id = ""

    for arg in argv:
        if arg.startswith("--now="):
            now_override = parse_iso(arg.split("=", 1)[1])
        elif arg.startswith("--vs-prod-dir="):
            val = arg.split("=", 1)[1].strip()
            if val:
                vs_prod_dir = Path(val)
        elif arg.startswith("--run-id="):
            run_id = arg.split("=", 1)[1].strip()
        elif arg == "--color":
            color_mode = True
        elif arg == "--no-color":
            color_mode = False
        elif data_dir is None:
            data_dir = Path(arg)

    if data_dir is None:
        print(
            "Uso: maestroStatusRender.py <data_dir> [--now=<ISO>] [--vs-prod-dir=<path>] [--run-id=<id>] [--color|--no-color]\n"
            "     maestroStatusRender.py --merge-bench <target_json> <new_json> [seed]",
            file=sys.stderr,
        )
        return 2

    if color_mode is None:
        use_color = sys.stdout.isatty() and not os.environ.get("NO_COLOR")
    else:
        use_color = color_mode

    now_utc = now_override or datetime.now(timezone.utc)
    print(render_dashboard(data_dir, now_utc, vs_prod_dir=vs_prod_dir, use_color=use_color, run_id=run_id))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
