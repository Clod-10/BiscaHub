#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
REGION="us-central1"
TOPIC="billing-kill-switch"
FN_NAME="billing-kill-switch"

echo "=== Test kill switch su ${PROJECT_ID} ==="
gcloud config set project "$PROJECT_ID" >/dev/null

RUNNING_VMS="$(gcloud compute instances list --project="$PROJECT_ID" --format='value(name)')"
if [[ -n "$RUNNING_VMS" ]]; then
  echo "ERRORE: esistono VM attive (${RUNNING_VMS}). Fermale prima di testare il kill switch."
  exit 1
fi

BILLING_ACCOUNT="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingAccountName)' | sed 's#billingAccounts/##')"
if [[ -z "$BILLING_ACCOUNT" ]]; then
  echo "ERRORE: fatturazione non collegata a ${PROJECT_ID}."
  exit 1
fi

relink_billing() {
  echo "Ricollegamento fatturazione (${BILLING_ACCOUNT}) a ${PROJECT_ID}..."
  gcloud billing projects link "$PROJECT_ID" --billing-account="$BILLING_ACCOUNT" >/dev/null || true
  FINAL_STATUS="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingEnabled)' || echo 'UNKNOWN')"
  echo "Stato finale billingEnabled=${FINAL_STATUS}"
}
trap relink_billing EXIT

echo "Invio messaggio di test {costAmount: 999, budgetAmount: 200} sul topic ${TOPIC}..."
gcloud pubsub topics publish "$TOPIC" --message='{"costAmount": 999, "budgetAmount": 200}'

OK=0
for i in $(seq 1 18); do
  sleep 10
  STATUS="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingEnabled)' || echo 'UNKNOWN')"
  echo "  [${i}/18] billingEnabled=${STATUS}"
  if [[ "$STATUS" == "False" ]]; then
    OK=1
    break
  fi
done

if [[ "$OK" -eq 1 ]]; then
  echo "KILL SWITCH OK"
else
  echo "FALLITO: il billing non è stato disabilitato entro 180s."
  gcloud functions logs read "$FN_NAME" --region="$REGION" --gen2 --limit=50 || true
  exit 1
fi
