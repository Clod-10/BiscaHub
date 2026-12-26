#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
REGION="us-central1"
TOPIC="billing-kill-switch"
SA_NAME="killswitch-sa"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
FN_NAME="billing-kill-switch"
BUDGET_NAME="biscahub-training kill switch"
BUDGET_AMOUNT="${BUDGET:-200}"

echo "=== Configurazione kill switch su ${PROJECT_ID} ==="
gcloud config set project "$PROJECT_ID"
gcloud config set billing/quota_project "$PROJECT_ID"

echo "=== Abilitazione API richieste ==="
gcloud services enable \
  cloudbilling.googleapis.com \
  billingbudgets.googleapis.com \
  pubsub.googleapis.com \
  cloudfunctions.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  eventarc.googleapis.com \
  logging.googleapis.com \
  compute.googleapis.com \
  storage.googleapis.com

BILLING_ACCOUNT="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingAccountName)' | sed 's#billingAccounts/##')"
if [[ -z "$BILLING_ACCOUNT" ]]; then
  echo "ERRORE: nessun account di fatturazione collegato a ${PROJECT_ID}."
  exit 1
fi
CURRENCY="$(gcloud billing accounts describe "$BILLING_ACCOUNT" --format='value(currencyCode)')"
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
echo "Billing account: ${BILLING_ACCOUNT} (${CURRENCY}) | Project number: ${PROJECT_NUMBER}"

echo "=== Topic Pub/Sub ${TOPIC} ==="
if ! gcloud pubsub topics describe "$TOPIC" >/dev/null 2>&1; then
  gcloud pubsub topics create "$TOPIC"
else
  echo "Topic già esistente."
fi

if ! gcloud pubsub topics add-iam-policy-binding "$TOPIC" \
  --member="serviceAccount:billing-budget-alert@system.gserviceaccount.com" \
  --role="roles/pubsub.publisher" >/dev/null; then
  echo "AVVISO: binding manuale su Pub/Sub non riuscito (il budget concede il permesso automaticamente)."
fi

echo "=== Service Account ${SA_EMAIL} ==="
if ! gcloud iam service-accounts describe "$SA_EMAIL" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SA_NAME" --display-name="Billing Kill Switch SA"
else
  echo "Service Account già esistente."
fi

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/viewer" \
  --condition=None >/dev/null

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/billing.projectManager" \
  --condition=None >/dev/null

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/run.invoker" \
  --condition=None >/dev/null

gcloud billing accounts add-iam-policy-binding "$BILLING_ACCOUNT" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/billing.admin" >/dev/null

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role="roles/cloudbuild.builds.builder" \
  --condition=None >/dev/null

echo "Attesa propagazione IAM (10s)..."
sleep 10

echo "=== Deploy Cloud Function Gen2 ${FN_NAME} ==="
gcloud functions deploy "$FN_NAME" \
  --gen2 \
  --region="$REGION" \
  --runtime=python312 \
  --source=scripts/cloud/killswitch \
  --entry-point=stop_billing \
  --trigger-topic="$TOPIC" \
  --service-account="$SA_EMAIL" \
  --trigger-service-account="$SA_EMAIL" \
  --set-env-vars="TARGET_PROJECT_ID=${PROJECT_ID}" \
  --max-instances=1 \
  --memory=256Mi \
  --quiet

echo "=== Budget ${BUDGET_NAME} (${BUDGET_AMOUNT} ${CURRENCY}, esclusi crediti) ==="
EXISTING_BUDGETS="$(gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" --format='value(displayName)')"
if grep -Fxq "$BUDGET_NAME" <<< "$EXISTING_BUDGETS"; then
  echo "Budget già esistente: ${BUDGET_NAME}"
else
  gcloud billing budgets create \
    --billing-account="$BILLING_ACCOUNT" \
    --display-name="$BUDGET_NAME" \
    --budget-amount="${BUDGET_AMOUNT}${CURRENCY}" \
    --filter-projects="projects/${PROJECT_ID}" \
    --credit-types-treatment=exclude-all-credits \
    --start-date=2026-12-01 \
    --end-date=2027-03-10 \
    --threshold-rule=percent=0.5 \
    --threshold-rule=percent=0.9 \
    --threshold-rule=percent=1.0 \
    --notifications-rule-pubsub-topic="projects/${PROJECT_ID}/topics/${TOPIC}"
fi

echo ""
echo "=== RIEPILOGO KILL SWITCH ==="
echo "Progetto: ${PROJECT_ID}"
echo "Regione:  ${REGION}"
echo "Topic:    projects/${PROJECT_ID}/topics/${TOPIC}"
echo "Funzione: ${FN_NAME}"
echo "Budget:   ${BUDGET_AMOUNT} ${CURRENCY} (lordi, crediti esclusi, fino al 2027-03-10)"
echo "Prossimo passo: esegui bash scripts/cloud/testKillSwitch.sh"
