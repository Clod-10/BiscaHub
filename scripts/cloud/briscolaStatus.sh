#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
BUCKET="${PROJECT_ID}-maestro"
RUN_ID="${RUN_ID:-briscola_r1}"
GCS_BASE="gs://${BUCKET}/runs/${RUN_ID}"

gcloud config set project "$PROJECT_ID" >/dev/null 2>&1 || true

VM_LINE="$(gcloud compute instances list --project="$PROJECT_ID" --filter='name=maestro-briscola' --format='value(name,status,machineType.basename(),zone.basename(),creationTimestamp)' 2>/dev/null || true)"
DONE_TS="$(gcloud storage cat "${GCS_BASE}/PIPELINE_DONE_briscola" 2>/dev/null || true)"

echo "──────────────────────────────────────────────────────────────"
echo "  BISCAHUB BRISCOLA A 5 MAESTRO · STATO PIPELINE ($(TZ=Europe/Rome date '+%H:%M IT'))"
echo "──────────────────────────────────────────────────────────────"
echo "Run ID:    ${RUN_ID} (${GCS_BASE})"

if [[ -n "$VM_LINE" ]]; then
  IFS=$'\t' read -r vm_name vm_status vm_machine vm_zone vm_created <<< "$VM_LINE"
  python3 - "$vm_name" "$vm_status" "$vm_machine" "$vm_zone" "$vm_created" <<'PY'
import sys, datetime
name, status, machine, zone, created = sys.argv[1:6]
rate = 0.54 if "32" in machine else 0.27 if "16" in machine else 0.14
try:
    ts = datetime.datetime.fromisoformat(created.replace("Z", "+00:00"))
    secs = max(0, int((datetime.datetime.now(datetime.timezone.utc) - ts).total_seconds()))
    h, rem = divmod(secs, 3600)
    m = rem // 60
    cost = (secs / 3600.0) * rate
    print(f"VM:        {status} ({machine} Spot, {zone})")
    print(f"Uptime:    {h}h {m:02d}m   |   Costo finora: ~{cost:.2f} € ({rate:.2f} €/h)")
except Exception:
    print(f"VM:        {status} ({machine} Spot, {zone})")
PY
elif [[ -n "$DONE_TS" ]]; then
  echo "VM:        chiusa (auto-eliminata) · PIPELINE_DONE_briscola (${DONE_TS})"
else
  echo "VM:        NON ATTIVA (nessuna istanza maestro-briscola)"
fi

echo ""
CANDS="$(gcloud storage ls "${GCS_BASE}/checkpoints/briscola/candidates/" 2>/dev/null | xargs -r -n1 basename | tr '\n' ' ' || true)"
echo "Candidati salvati: ${CANDS:-nessuno ancora}"

echo ""
echo "=== ULTIME RIGHE TRAINING (train.log) ==="
TRAIN_LOG="$(gcloud storage cat "${GCS_BASE}/checkpoints/briscola/train.log" 2>/dev/null || true)"
if [[ -n "$TRAIN_LOG" ]]; then
  printf '%s\n' "$TRAIN_LOG" | grep -E '^(\[Briscola|===|  Play |  Auction |  \[Init\]|  \[Calibration\]|  Epoch |  \[scalar\]|  Saved |  \[swa\])' | tail -n 26 || true
else
  echo "(train.log non ancora sincronizzato — attendi ~5 min dall'avvio VM)"
  VM_LOG="$(gcloud storage cat "${GCS_BASE}/logs/maestro_briscola.log" 2>/dev/null || true)"
  if [[ -n "$VM_LOG" ]]; then
    echo "--- Ultime righe log VM ---"
    printf '%s\n' "$VM_LOG" | grep -v '^Copying ' | tail -n 12 || true
  fi
fi

EVAL_MD="$(gcloud storage cat "${GCS_BASE}/checkpoints/briscola/eval/report.md" 2>/dev/null || true)"
if [[ -n "$EVAL_MD" ]]; then
  echo ""
  echo "=== EVALUATION ==="
  printf '%s\n' "$EVAL_MD"
fi

TUNE_MD="$(gcloud storage cat "${GCS_BASE}/checkpoints/tuning/briscola_tune.md" 2>/dev/null || true)"
if [[ -n "$TUNE_MD" ]]; then
  echo ""
  echo "=== TUNING ==="
  printf '%s\n' "$TUNE_MD"
fi

CAL_MD="$(gcloud storage cat "${GCS_BASE}/checkpoints/calibration/briscola_calibration.md" 2>/dev/null || true)"
if [[ -n "$CAL_MD" ]]; then
  echo ""
  echo "=== CALIBRAZIONE ELO & PERSONALITA ==="
  printf '%s\n' "$CAL_MD"
fi

echo ""
if [[ -n "$DONE_TS" ]]; then
  echo "PIPELINE COMPLETATA! Per condividere i risultati esegui:"
  echo "  RUN_ID=${RUN_ID} bash scripts/cloud/shareResults.sh"
elif [[ -z "$VM_LINE" ]]; then
  echo "ATTENZIONE: VM assente prima del completamento (preemption Spot o errore)."
  echo "Per riprendere dai checkpoint su GCS:"
  echo "  GAMES=briscola RUN_ID=${RUN_ID} bash scripts/cloud/launchMaestroVm.sh"
fi
