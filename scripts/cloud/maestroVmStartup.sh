#!/usr/bin/env bash
set -euo pipefail

LOG_FILE="/var/log/maestro.log"
exec >>"$LOG_FILE" 2>&1

META_BASE="http://metadata.google.internal/computeMetadata/v1/instance"
META_HDR="Metadata-Flavor: Google"

get_meta() {
  curl -fs -H "$META_HDR" "${META_BASE}/$1"
}

BUCKET="$(get_meta attributes/bucket)"
BRANCH="$(get_meta attributes/branch || echo main)"
COMMIT="$(get_meta attributes/commit)"
GAMES="$(get_meta attributes/games)"
PROFILE="$(get_meta attributes/profile)"
TRAIN_ARGS="$(get_meta attributes/trainargs || true)"
RUN_ID="$(get_meta attributes/runid || true)"
if [[ -n "$RUN_ID" ]]; then
  GCS_BASE="gs://${BUCKET}/runs/${RUN_ID}"
else
  GCS_BASE="gs://${BUCKET}"
fi
NAME="$(get_meta name)"
ZONE_FULL="$(get_meta zone)"
ZONE="${ZONE_FULL##*/}"

SYNC_PID=""

self_delete() {
  if [[ -n "$SYNC_PID" ]]; then
    kill "$SYNC_PID" 2>/dev/null || true
  fi
  echo "[$(date -Is)] Auto-eliminazione ${NAME} (${ZONE})..."
  gcloud compute instances delete "$NAME" --zone "$ZONE" --quiet || shutdown -h now
}

die() {
  local code=$?
  trap - ERR
  echo "[$(date -Is)] ERRORE FATALE (exit=${code}). Carico log su ${GCS_BASE}/logs/..."
  gcloud storage cp "$LOG_FILE" "${GCS_BASE}/logs/maestro.log" || true
  self_delete
  exit "$code"
}
trap die ERR

echo "=== [$(date -Is)] Avvio Maestro VM ${NAME} (${ZONE}) ==="
echo "bucket=${BUCKET} runid=${RUN_ID:-legacy} gcs=${GCS_BASE} branch=${BRANCH} commit=${COMMIT} games=${GAMES} profile=${PROFILE} trainargs=${TRAIN_ARGS}"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y git curl build-essential ca-certificates

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

if ! command -v gcloud >/dev/null 2>&1; then
  snap install google-cloud-cli --classic
fi

echo "Node: $(node -v) | npm: $(npm -v) | CPU: $(nproc)"

rm -rf /opt/biscahub
git clone --branch "$BRANCH" --single-branch https://github.com/Clod-10/BiscaHub.git /opt/biscahub
cd /opt/biscahub
git checkout "$COMMIT"
npm install --no-audit --no-fund

mkdir -p /opt/ck
if gcloud storage ls "${GCS_BASE}/checkpoints/" >/dev/null 2>&1; then
  echo "[$(date -Is)] Ripristino checkpoint esistenti da ${GCS_BASE}/checkpoints/..."
  gcloud storage rsync -r "${GCS_BASE}/checkpoints" /opt/ck
else
  echo "[$(date -Is)] Nessun checkpoint precedente trovato: avvio da zero."
fi

# Avvia sync periodico solo DOPO il restore iniziale
(
  while true; do
    sleep 300
    gcloud storage rsync -r --delete-unmatched-destination-objects /opt/ck "${GCS_BASE}/checkpoints" || true
    gcloud storage cp "$LOG_FILE" "${GCS_BASE}/logs/maestro.log" || true
  done
) &
SYNC_PID=$!

export NODE_OPTIONS="--max-old-space-size=24576"
NPROC="$(nproc)"
W=$(( NPROC - 1 ))
if [[ "$W" -lt 1 ]]; then W=1; fi

IFS=':' read -r -a GAME_ARR <<< "$GAMES"
PIDS=()
PID_GAMES=()

for g in "${GAME_ARR[@]}"; do
  mkdir -p "/opt/ck/${g}"
  if [[ "$g" == "tressette" ]]; then
    SCRIPT="scripts/trainTressetteMaestroRl.ts"
  elif [[ "$g" == "bisca" ]]; then
    SCRIPT="scripts/trainBiscaMaestroRl.ts"
  else
    echo "Gioco non supportato: ${g}"
    false
  fi
  echo "[$(date -Is)] Avvio training ${g} (workers=${W}, profile=${PROFILE})..."
  # shellcheck disable=SC2086
  node node_modules/tsx/dist/cli.mjs "$SCRIPT" \
    --profile="$PROFILE" \
    --workers="$W" \
    --checkpointDir="/opt/ck/${g}" \
    $TRAIN_ARGS >> "/opt/ck/${g}/train.log" 2>&1 &
  PIDS+=("$!")
  PID_GAMES+=("$g")
done

FAILED=0
for idx in "${!PIDS[@]}"; do
  pid="${PIDS[$idx]}"
  g="${PID_GAMES[$idx]}"
  if wait "$pid"; then
    echo "[$(date -Is)] Training ${g} completato con successo."
  else
    echo "[$(date -Is)] Training ${g} FALLITO (pid=${pid})."
    FAILED=1
  fi
done
if [[ "$FAILED" -ne 0 ]]; then
  false
fi

# Evaluation sequenziale (nessun training parallelo per non falsare le latenze)
for g in "${GAME_ARR[@]}"; do
  echo "[$(date -Is)] Avvio evaluation ${g} (workers=${NPROC}, profile=${PROFILE})..."
  node node_modules/tsx/dist/cli.mjs scripts/maestroEvalAll.ts \
    --game="$g" \
    --checkpointDir="/opt/ck/${g}" \
    --workers="$NPROC" \
    --profile="$PROFILE" >> "/opt/ck/${g}/eval.log" 2>&1
  echo "[$(date -Is)] Evaluation ${g} completata."
done

# Auto-tuning iperparametri Maestro v3 (+ oracolo diagnostico offline per Tressette)
mkdir -p /opt/ck/tuning
for g in "${GAME_ARR[@]}"; do
  echo "[$(date -Is)] Avvio tuning ${g} (workers=${NPROC}, profile=${PROFILE})..."
  node node_modules/tsx/dist/cli.mjs scripts/tuneMaestroParams.ts \
    --game="$g" \
    --checkpointDir="/opt/ck/${g}" \
    --outDir="/opt/ck/tuning" \
    --workers="$NPROC" \
    --profile="$PROFILE" >> "/opt/ck/tuning/${g}.log" 2>&1
  echo "[$(date -Is)] Tuning ${g} completato."
done

# Calibrazione diagnostica ELO & personalità (sequenziale)
mkdir -p /opt/ck/calibration
for g in "${GAME_ARR[@]}"; do
  echo "[$(date -Is)] Avvio calibrazione ELO/personalità ${g} (workers=${NPROC}, profile=${PROFILE})..."
  node node_modules/tsx/dist/cli.mjs scripts/calibrateEloPersonalities.ts \
    --game="$g" \
    --checkpointDir="/opt/ck/${g}" \
    --tuneFile="/opt/ck/tuning/${g}_tune.json" \
    --outDir="/opt/ck/calibration" \
    --workers="$NPROC" \
    --profile="$PROFILE" >> "/opt/ck/calibration/${g}.log" 2>&1
  echo "[$(date -Is)] Calibrazione ${g} completata."
done

echo "[$(date -Is)] Sincronizzazione finale checkpoint e log..."
gcloud storage rsync -r --delete-unmatched-destination-objects /opt/ck "${GCS_BASE}/checkpoints"
gcloud storage cp "$LOG_FILE" "${GCS_BASE}/logs/maestro.log"
printf '%s\n' "$(date -Is)" | gcloud storage cp - "${GCS_BASE}/PIPELINE_DONE"

echo "=== [$(date -Is)] PIPELINE COMPLETATA ==="
trap - ERR
self_delete
