#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
REGION="us-central1"
VM_NAME="maestro-train"
BUCKET="${PROJECT_ID}-maestro"

GAMES="${GAMES:-tressette:bisca}"
PROFILE="${PROFILE:-cloud}"
MACHINE="${MACHINE:-c2d-highcpu-32}"
MAX_HOURS="${MAX_HOURS:-36}"
TRAIN_ARGS="${TRAIN_ARGS:-}"
RUN_ID="${RUN_ID:-r2}"
BRANCH="${BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"

gcloud config set project "$PROJECT_ID" >/dev/null

EXISTING="$(gcloud compute instances list --project="$PROJECT_ID" --filter="name=${VM_NAME}" --format='value(name)')"
if [[ -n "$EXISTING" ]]; then
  echo "ERRORE: l'istanza ${VM_NAME} esiste già. Usa scripts/cloud/maestroStatus.sh per controllarla."
  exit 1
fi

if ! gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1; then
  echo "Creazione bucket gs://${BUCKET} in ${REGION}..."
  gcloud storage buckets create "gs://${BUCKET}" \
    --project="$PROJECT_ID" \
    --location="$REGION" \
    --uniform-bucket-level-access
fi

PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
COMPUTE_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

echo "Configurazione permessi per ${COMPUTE_SA}..."
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" \
  --member="serviceAccount:${COMPUTE_SA}" \
  --role="roles/storage.objectAdmin" >/dev/null

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${COMPUTE_SA}" \
  --role="roles/compute.instanceAdmin.v1" \
  --condition=None >/dev/null

COMMIT="$(git rev-parse HEAD)"
echo "Avvio ${VM_NAME} (${MACHINE}, SPOT, max ${MAX_HOURS}h) su commit ${COMMIT}..."

CREATED_ZONE=""
for Z in us-central1-a us-central1-b us-central1-c us-central1-f; do
  echo "Tentativo zona ${Z}..."
  if gcloud compute instances create "$VM_NAME" \
    --project="$PROJECT_ID" \
    --zone="$Z" \
    --machine-type="$MACHINE" \
    --provisioning-model=SPOT \
    --instance-termination-action=DELETE \
    --max-run-duration="${MAX_HOURS}h" \
    --image-family=ubuntu-2404-lts-amd64 \
    --image-project=ubuntu-os-cloud \
    --boot-disk-size=50GB \
    --boot-disk-type=pd-balanced \
    --scopes=cloud-platform \
    --service-account="$COMPUTE_SA" \
    --metadata="bucket=${BUCKET},branch=${BRANCH},commit=${COMMIT},games=${GAMES},profile=${PROFILE},trainargs=${TRAIN_ARGS},runid=${RUN_ID}" \
    --metadata-from-file="startup-script=scripts/cloud/maestroVmStartup.sh"; then
    CREATED_ZONE="$Z"
    break
  fi
  echo "Zona ${Z} non disponibile, provo la successiva..."
done

if [[ -z "$CREATED_ZONE" ]]; then
  echo "ERRORE: nessuna zona us-central1 disponibile per ${MACHINE} Spot."
  exit 1
fi

MAX_COST="$(python3 -c "print(f'{${MAX_HOURS} * 0.54:.2f}')" 2>/dev/null || echo "${MAX_HOURS} * 0.54")"
echo ""
echo "=== VM AVVIATA ==="
echo "Nome:          ${VM_NAME}"
echo "Zona:          ${CREATED_ZONE}"
echo "Giochi:        ${GAMES}"
echo "Profilo:       ${PROFILE}"
echo "Run ID:        ${RUN_ID:-legacy}"
echo "Branch:        ${BRANCH}"
echo "Commit:        ${COMMIT}"
echo "Costo massimo: ~${MAX_COST} € (auto-eliminazione dopo ${MAX_HOURS}h o a fine lavoro)"
echo "Monitora con:  bash scripts/cloud/maestroStatus.sh"
