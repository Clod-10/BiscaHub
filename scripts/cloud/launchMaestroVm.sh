#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
REGION="us-central1"
BUCKET="${PROJECT_ID}-maestro"

GAMES="${GAMES:-tressette:bisca}"
PROFILE="${PROFILE:-cloud}"
MAX_HOURS="${MAX_HOURS:-36}"
TRAIN_ARGS="${TRAIN_ARGS:-}"
if [[ -z "${RUN_ID:-}" ]]; then
  if [[ "$GAMES" == "briscola" ]]; then
    RUN_ID="briscola_r2"
  else
    RUN_ID="r6"
  fi
fi
if [[ -z "${WARM_FROM_RUN+x}" ]]; then
  if [[ "$GAMES" == "briscola" && "$RUN_ID" == "briscola_r2" ]]; then
    WARM_FROM_RUN="briscola_r1"
  elif [[ "$RUN_ID" == "r6" ]]; then
    WARM_FROM_RUN="r5"
  else
    WARM_FROM_RUN=""
  fi
fi
DUAL_VM="${DUAL_VM:-1}"
MACHINE_OVERRIDE="${MACHINE:-}"
BRANCH="${BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"

gcloud config set project "$PROJECT_ID" >/dev/null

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

launch_one() {
  local vm_name="$1"
  local vm_games="$2"
  local zone_list="$3"
  local machine_list="$4"
  local vm_run_id="${5:-$RUN_ID}"
  local vm_warm_from="${6:-$WARM_FROM_RUN}"

  if [[ "${SKIP_DONE:-1}" == "1" ]]; then
    local all_done=1
    local IFS_DONE="$IFS"
    IFS=':' read -r -a chk_games <<< "$vm_games"
    IFS="$IFS_DONE"
    local gcs_check
    if [[ -n "$vm_run_id" ]]; then
      gcs_check="gs://${BUCKET}/runs/${vm_run_id}"
    else
      gcs_check="gs://${BUCKET}"
    fi
    for g in "${chk_games[@]}"; do
      if ! gcloud storage ls "${gcs_check}/PIPELINE_DONE_${g}" >/dev/null 2>&1; then
        all_done=0
        break
      fi
    done
    if [[ "$all_done" == "1" ]]; then
      echo "INFO: ${vm_name} (${vm_games}) già completata su ${gcs_check}, salto."
      return 0
    fi
  fi

  local existing
  existing="$(gcloud compute instances list --project="$PROJECT_ID" --filter="name=${vm_name}" --format='value(name)')"
  if [[ -n "$existing" ]]; then
    echo "ATTENZIONE: l'istanza ${vm_name} esiste già, salto."
    return 0
  fi

  local created_zone=""
  local created_machine=""
  local IFS_SAVED="$IFS"
  IFS=' ' read -r -a machines <<< "$machine_list"
  IFS=' ' read -r -a zones <<< "$zone_list"
  IFS="$IFS_SAVED"

  for m in "${machines[@]}"; do
    for z in "${zones[@]}"; do
      echo "Tentativo ${vm_name} (${m}, SPOT) in ${z}..."
      if gcloud compute instances create "$vm_name" \
        --project="$PROJECT_ID" \
        --zone="$z" \
        --machine-type="$m" \
        --provisioning-model=SPOT \
        --instance-termination-action=DELETE \
        --max-run-duration="${MAX_HOURS}h" \
        --image-family=ubuntu-2404-lts-amd64 \
        --image-project=ubuntu-os-cloud \
        --boot-disk-size=60GB \
        --boot-disk-type=pd-balanced \
        --scopes=cloud-platform \
        --service-account="$COMPUTE_SA" \
        --metadata="bucket=${BUCKET},branch=${BRANCH},commit=${COMMIT},games=${vm_games},profile=${PROFILE},trainargs=${TRAIN_ARGS},runid=${vm_run_id},warmfromrun=${vm_warm_from}" \
        --metadata-from-file="startup-script=scripts/cloud/maestroVmStartup.sh"; then
        created_zone="$z"
        created_machine="$m"
        break 2
      fi
      echo "Non disponibile (${m} in ${z}), provo alternativa..."
    done
  done

  if [[ -z "$created_zone" ]]; then
    echo "ERRORE: impossibile creare ${vm_name} nelle zone [${zone_list}]." >&2
    return 1
  fi

  local rate="0.54"
  if [[ "$created_machine" == "c2d-highcpu-56" ]]; then rate="0.95"
  elif [[ "$created_machine" == "c2d-highcpu-16" ]]; then rate="0.27"
  elif [[ "$created_machine" == "c2d-highcpu-8" ]]; then rate="0.14"
  fi
  local max_cost
  max_cost="$(python3 -c "print(f'{${MAX_HOURS} * ${rate}:.2f}')" 2>/dev/null || echo "${MAX_HOURS} * ${rate}")"
  echo "  -> AVVIATA ${vm_name}: ${created_machine} in ${created_zone} (giochi=${vm_games}, run=${vm_run_id}${vm_warm_from:+, warm=${vm_warm_from}}, ~${rate} €/h, cap ${MAX_HOURS}h ~${max_cost} €)"
}

echo "Avvio Maestro v4 (${GAMES}) su commit ${COMMIT} (branch=${BRANCH}, dual=${DUAL_VM})..."

DEFAULT_MACHINES="c2d-highcpu-32 c2d-highcpu-16"
if [[ -n "$MACHINE_OVERRIDE" ]]; then
  DEFAULT_MACHINES="$MACHINE_OVERRIDE"
fi

if [[ "$GAMES" == "all" ]]; then
  launch_one "maestro-tressette" "tressette" "us-central1-a us-central1-b us-central1-c us-central1-f" "$DEFAULT_MACHINES" "r6" "r5"
  launch_one "maestro-bisca" "bisca" "us-east1-b us-east1-c us-east1-d" "$DEFAULT_MACHINES" "r6" "r5"
  launch_one "maestro-briscola" "briscola" "us-west1-a us-west1-b us-west1-c us-central1-a us-central1-b us-east1-b" "$DEFAULT_MACHINES" "briscola_r2" "briscola_r1"
elif [[ "$DUAL_VM" == "1" && "$GAMES" == "tressette:bisca" ]]; then
  launch_one "maestro-tressette" "tressette" "us-central1-a us-central1-b us-central1-c us-central1-f" "$DEFAULT_MACHINES" "$RUN_ID" "$WARM_FROM_RUN"
  launch_one "maestro-bisca" "bisca" "us-east1-b us-east1-c us-east1-d" "$DEFAULT_MACHINES" "$RUN_ID" "$WARM_FROM_RUN"
elif [[ "$GAMES" == "briscola" ]]; then
  launch_one "maestro-briscola" "briscola" "us-central1-a us-central1-b us-central1-c us-central1-f us-east1-b us-east1-c" "$DEFAULT_MACHINES" "$RUN_ID" "$WARM_FROM_RUN"
else
  launch_one "maestro-train" "$GAMES" "us-central1-a us-central1-b us-central1-c us-central1-f" "$DEFAULT_MACHINES" "$RUN_ID" "$WARM_FROM_RUN"
fi

echo ""
echo "=== AVVIO COMPLETATO ==="
echo "Commit:        ${COMMIT}"
if [[ "$GAMES" == "all" ]]; then
  echo "Run IDs:       tressette=r6 (warm r5), bisca=r6 (warm r5), briscola=briscola_r2 (warm briscola_r1)"
  echo "Monitora con:  bash scripts/cloud/maestroStatus.sh"
  echo "               bash scripts/cloud/briscolaStatus.sh"
elif [[ "$GAMES" == "briscola" ]]; then
  echo "Run ID:        ${RUN_ID}${WARM_FROM_RUN:+ (warm start: ${WARM_FROM_RUN})}"
  echo "Monitora con:  bash scripts/cloud/briscolaStatus.sh"
else
  echo "Run ID:        ${RUN_ID}${WARM_FROM_RUN:+ (warm start: ${WARM_FROM_RUN})}"
  echo "Monitora con:  bash scripts/cloud/maestroStatus.sh"
fi
