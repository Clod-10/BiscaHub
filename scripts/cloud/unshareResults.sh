#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
PUB_BUCKET="${PROJECT_ID}-maestro-pub"

if gcloud storage buckets describe "gs://${PUB_BUCKET}" >/dev/null 2>&1; then
  echo "Eliminazione bucket pubblico gs://${PUB_BUCKET}..."
  gcloud storage rm -r "gs://${PUB_BUCKET}"
  echo "Bucket eliminato."
else
  echo "Bucket gs://${PUB_BUCKET} non presente."
fi
