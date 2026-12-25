#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
BUCKET="${PROJECT_ID}-maestro"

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
    echo "--- ${g}/train.log (ultime 15 righe) ---"
    gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/train.log" | tail -n 15
    echo ""
  fi
  if gcloud storage ls "gs://${BUCKET}/checkpoints/${g}/eval.log" >/dev/null 2>&1; then
    echo "--- ${g}/eval.log (ultime 10 righe) ---"
    gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/eval.log" | tail -n 10
    echo ""
  fi
done

if gcloud storage ls "gs://${BUCKET}/checkpoints/calibration/" >/dev/null 2>&1; then
  echo "--- checkpoints/calibration/ ---"
  gcloud storage ls "gs://${BUCKET}/checkpoints/calibration/"
  echo ""
fi
