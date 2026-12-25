#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
REGION="us-central1"
SRC_BUCKET="${PROJECT_ID}-maestro"
PUB_BUCKET="${PROJECT_ID}-maestro-pub"

if ! gcloud storage buckets describe "gs://${PUB_BUCKET}" >/dev/null 2>&1; then
  echo "Creazione bucket pubblico ${PUB_BUCKET}..."
  gcloud storage buckets create "gs://${PUB_BUCKET}" \
    --project="$PROJECT_ID" \
    --location="$REGION" \
    --uniform-bucket-level-access
fi

echo "Copia candidates e eval in gs://${PUB_BUCKET}..."
for g in tressette bisca; do
  if gcloud storage ls "gs://${SRC_BUCKET}/checkpoints/${g}/candidates/" >/dev/null 2>&1; then
    gcloud storage cp -r "gs://${SRC_BUCKET}/checkpoints/${g}/candidates" "gs://${PUB_BUCKET}/${g}/"
  fi
  if gcloud storage ls "gs://${SRC_BUCKET}/checkpoints/${g}/eval/" >/dev/null 2>&1; then
    gcloud storage cp -r "gs://${SRC_BUCKET}/checkpoints/${g}/eval" "gs://${PUB_BUCKET}/${g}/"
  fi
done

if gcloud storage ls "gs://${SRC_BUCKET}/checkpoints/calibration/" >/dev/null 2>&1; then
  gcloud storage cp -r "gs://${SRC_BUCKET}/checkpoints/calibration" "gs://${PUB_BUCKET}/"
fi

gcloud storage buckets add-iam-policy-binding "gs://${PUB_BUCKET}" \
  --member="allUsers" \
  --role="roles/storage.objectViewer" >/dev/null

echo ""
echo "=== URL PUBBLICI DEI RISULTATI ==="
gcloud storage ls -r "gs://${PUB_BUCKET}/**" | while read -r obj; do
  rel="${obj#gs://${PUB_BUCKET}/}"
  echo "https://storage.googleapis.com/${PUB_BUCKET}/${rel}"
done
echo ""
echo "Quando hai finito di scaricare i file, esegui: bash scripts/cloud/unshareResults.sh"
