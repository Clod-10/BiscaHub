#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
echo "=== Arresto d'emergenza su ${PROJECT_ID} ==="

VMS="$(gcloud compute instances list --project="$PROJECT_ID" --format='value(name,zone)')"
if [[ -z "$VMS" ]]; then
  echo "Nessuna istanza VM attiva."
  exit 0
fi

while read -r name zone; do
  if [[ -n "$name" && -n "$zone" ]]; then
    echo "Eliminazione ${name} (${zone})..."
    gcloud compute instances delete "$name" --project="$PROJECT_ID" --zone="$zone" --quiet
  fi
done <<< "$VMS"

echo "Tutte le istanze VM sono state eliminate."
