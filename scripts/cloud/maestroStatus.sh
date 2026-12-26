#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
BUCKET="${PROJECT_ID}-maestro"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

MODE="dashboard"
WATCH_SEC=120

while [[ $# -gt 0 ]]; do
  case "$1" in
    --raw)
      MODE="raw"
      shift
      ;;
    --watch)
      MODE="watch"
      if [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]]; then
        WATCH_SEC="$2"
        shift 2
      else
        shift
      fi
      ;;
    --watch=*)
      MODE="watch"
      WATCH_SEC="${1#--watch=}"
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Uso: bash scripts/cloud/maestroStatus.sh [opzioni]

Opzioni:
  (nessuna)       Mostra dashboard compatta con %, metriche ed ETA
  --watch [sec]   Aggiorna automaticamente ogni N secondi (default: 120, min: 15)
  --raw           Mostra la coda grezza dei log (utile per debug)
  -h, --help      Mostra questo messaggio
EOF
      exit 0
      ;;
    *)
      echo "Opzione non riconosciuta: $1 (usa --help)" >&2
      exit 2
      ;;
  esac
done

if ! [[ "$WATCH_SEC" =~ ^[0-9]+$ ]] || [[ "$WATCH_SEC" -lt 15 ]]; then
  WATCH_SEC=15
fi

if command -v python3 >/dev/null 2>&1; then
  PY_BIN="python3"
elif command -v python >/dev/null 2>&1; then
  PY_BIN="python"
else
  PY_BIN=""
fi

run_raw() {
  echo "=== VM attive su ${PROJECT_ID} ==="
  gcloud compute instances list --project="$PROJECT_ID"

  echo ""
  echo "=== Ultimo stato pipeline ==="
  if gcloud storage ls "gs://${BUCKET}/PIPELINE_DONE" >/dev/null 2>&1; then
    echo "PIPELINE_DONE: $(gcloud storage cat "gs://${BUCKET}/PIPELINE_DONE")"
  else
    echo "PIPELINE_DONE: non ancora presente"
  fi

  echo ""
  echo "=== Ultime 40 righe maestro.log ==="
  gcloud storage cat "gs://${BUCKET}/logs/maestro.log" 2>/dev/null | tail -n 40 || echo "(log non ancora disponibile)"

  echo ""
  echo "=== Stato checkpoint giochi ==="
  for g in tressette bisca; do
    if gcloud storage ls "gs://${BUCKET}/checkpoints/${g}/state.json" >/dev/null 2>&1; then
      echo "--- ${g}/state.json ---"
      gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/state.json"
      echo ""
    fi
    if gcloud storage ls "gs://${BUCKET}/checkpoints/${g}/train.log" >/dev/null 2>&1; then
      echo "--- ${g}/train.log (ultime 20 righe) ---"
      gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/train.log" | tail -n 20
      echo ""
    fi
    if gcloud storage ls "gs://${BUCKET}/checkpoints/${g}/eval.log" >/dev/null 2>&1; then
      echo "--- ${g}/eval.log (ultime 15 righe) ---"
      gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/eval.log" | tail -n 15
      echo ""
    fi
  done

  if gcloud storage ls "gs://${BUCKET}/checkpoints/calibration/" >/dev/null 2>&1; then
    echo "--- checkpoints/calibration/ ---"
    gcloud storage ls "gs://${BUCKET}/checkpoints/calibration/"
    echo ""
  fi
}

run_dashboard() {
  if [[ -z "$PY_BIN" ]]; then
    echo "AVVISO: python3 non trovato, ripiego sulla vista --raw." >&2
    run_raw
    return 0
  fi

  local tmp_dir
  tmp_dir="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp_dir'; trap - RETURN" RETURN

  # Fetch read-only in parallelo
  gcloud compute instances list --project="$PROJECT_ID" --format=json >"${tmp_dir}/vms.json" 2>/dev/null &
  gcloud storage cat "gs://${BUCKET}/PIPELINE_DONE" >"${tmp_dir}/pipeline_done.txt" 2>/dev/null &
  gcloud storage cat "gs://${BUCKET}/logs/maestro.log" >"${tmp_dir}/maestro.log" 2>/dev/null &
  gcloud storage ls --json "gs://${BUCKET}/logs/maestro.log" >"${tmp_dir}/maestro_log_meta.json" 2>/dev/null &

  for g in tressette bisca; do
    gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/state.json" >"${tmp_dir}/${g}_state.json" 2>/dev/null &
    gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/train.log" >"${tmp_dir}/${g}_train.log" 2>/dev/null &
    gcloud storage ls --json "gs://${BUCKET}/checkpoints/${g}/train.log" >"${tmp_dir}/${g}_train_meta.json" 2>/dev/null &
    gcloud storage ls "gs://${BUCKET}/checkpoints/${g}/shards/**" >"${tmp_dir}/${g}_shards.txt" 2>/dev/null &
    gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/eval.log" >"${tmp_dir}/${g}_eval.log" 2>/dev/null &
    gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/eval/report.json" >"${tmp_dir}/${g}_eval_report.json" 2>/dev/null &
    gcloud storage cat "gs://${BUCKET}/checkpoints/calibration/${g}.log" >"${tmp_dir}/${g}_calib.log" 2>/dev/null &
    gcloud storage cat "gs://${BUCKET}/checkpoints/calibration/${g}_report.json" >"${tmp_dir}/${g}_calib_report.json" 2>/dev/null &
  done

  wait || true

  "$PY_BIN" "${SCRIPT_DIR}/maestroStatusRender.py" "$tmp_dir"

  if [[ -s "${tmp_dir}/pipeline_done.txt" ]]; then
    return 10
  fi
  return 0
}

if [[ "$MODE" == "raw" ]]; then
  run_raw
elif [[ "$MODE" == "watch" ]]; then
  while true; do
    if command -v clear >/dev/null 2>&1; then
      clear
    fi
    rc=0
    run_dashboard || rc=$?
    if [[ "$rc" -eq 10 ]]; then
      echo ""
      echo "Monitoraggio automatico terminato (PIPELINE_DONE rilevato)."
      exit 0
    fi
    echo ""
    echo "Prossimo aggiornamento tra ${WATCH_SEC}s (Ctrl+C per uscire)..."
    sleep "$WATCH_SEC"
  done
else
  rc=0
  run_dashboard || rc=$?
  if [[ "$rc" -eq 10 ]]; then
    exit 0
  fi
  exit "$rc"
fi
