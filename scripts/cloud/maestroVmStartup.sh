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
WARM_FROM_RUN="$(get_meta attributes/warmfromrun || true)"
if [[ -n "$RUN_ID" ]]; then
  GCS_BASE="gs://${BUCKET}/runs/${RUN_ID}"
else
  GCS_BASE="gs://${BUCKET}"
fi
NAME="$(get_meta name)"
ZONE_FULL="$(get_meta zone)"
ZONE="${ZONE_FULL##*/}"

IFS=':' read -r -a GAME_ARR <<< "$GAMES"
PRIMARY_TAG="${GAME_ARR[0]:-all}"
if [[ "${#GAME_ARR[@]}" -gt 1 ]]; then
  REMOTE_LOG="${GCS_BASE}/logs/maestro.log"
else
  REMOTE_LOG="${GCS_BASE}/logs/maestro_${PRIMARY_TAG}.log"
fi

SYNC_PID=""

sync_checkpoints() {
  for g in "${GAME_ARR[@]}"; do
    if [[ -d "/opt/ck/${g}" ]]; then
      gcloud storage rsync -r --delete-unmatched-destination-objects "/opt/ck/${g}" "${GCS_BASE}/checkpoints/${g}" || true
    fi
    if [[ -d "/opt/ck/tuning" ]]; then
      for f in /opt/ck/tuning/"${g}"*; do
        [[ -e "$f" ]] || continue
        gcloud storage cp "$f" "${GCS_BASE}/checkpoints/tuning/" || true
      done
    fi
    if [[ -d "/opt/ck/calibration" ]]; then
      for f in /opt/ck/calibration/"${g}"*; do
        [[ -e "$f" ]] || continue
        gcloud storage cp "$f" "${GCS_BASE}/checkpoints/calibration/" || true
      done
    fi
  done
  gcloud storage cp "$LOG_FILE" "$REMOTE_LOG" || true
}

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
  echo "[$(date -Is)] ERRORE FATALE (exit=${code}). Carico log su ${REMOTE_LOG}..."
  sync_checkpoints || true
  self_delete
  exit "$code"
}
trap die ERR

echo "=== [$(date -Is)] Avvio Maestro VM ${NAME} (${ZONE}) ==="
echo "bucket=${BUCKET} runid=${RUN_ID:-legacy} warmfromrun=${WARM_FROM_RUN:-none} gcs=${GCS_BASE} branch=${BRANCH} commit=${COMMIT} games=${GAMES} profile=${PROFILE} trainargs=${TRAIN_ARGS}"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y git curl build-essential ca-certificates python3 python3-venv python3-pip

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

if ! command -v gcloud >/dev/null 2>&1; then
  snap install google-cloud-cli --classic
fi

echo "Node: $(node -v) | npm: $(npm -v) | Python: $(python3 --version) | CPU: $(nproc)"

# Dedicated PyTorch CPU venv for ResMLP training (fast AVX2/multi-thread)
if [[ ! -x /opt/venv/bin/python ]]; then
  python3 -m venv /opt/venv
fi
/opt/venv/bin/pip install --upgrade pip --quiet
/opt/venv/bin/pip install --no-cache-dir numpy --quiet
/opt/venv/bin/pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu --quiet
export MAESTRO_PYTHON="/opt/venv/bin/python"
/opt/venv/bin/python -c "import torch, numpy; print('torch=' + torch.__version__ + ' numpy=' + numpy.__version__)"

rm -rf /opt/biscahub
git clone --branch "$BRANCH" --single-branch https://github.com/Clod-10/BiscaHub.git /opt/biscahub
cd /opt/biscahub
git checkout "$COMMIT"
npm install --no-audit --no-fund

# Fail fast if PyTorch <-> TypeScript ResMLP parity breaks
echo "[$(date -Is)] Verifica parità PyTorch <-> TypeScript ResMLP..."
node node_modules/tsx/dist/cli.mjs scripts/train/verifyTorchParity.ts

mkdir -p /opt/ck/tuning /opt/ck/calibration
for g in "${GAME_ARR[@]}"; do
  mkdir -p "/opt/ck/${g}"
  if gcloud storage ls "${GCS_BASE}/checkpoints/${g}/" >/dev/null 2>&1; then
    echo "[$(date -Is)] Ripristino checkpoint esistenti per ${g} da ${GCS_BASE}/checkpoints/${g}/..."
    gcloud storage rsync -r "${GCS_BASE}/checkpoints/${g}" "/opt/ck/${g}"
  else
    echo "[$(date -Is)] Nessun checkpoint precedente per ${g}: avvio da zero."
  fi
done

# Periodic per-game sync (safe for concurrent Dual-VM without root --delete!)
(
  while true; do
    sleep 300
    sync_checkpoints
  done
) &
SYNC_PID=$!

export NODE_OPTIONS="--max-old-space-size=24576"
NPROC="$(nproc)"
W=$(( NPROC - 1 ))
if [[ "$W" -lt 1 ]]; then W=1; fi

PIDS=()
PID_GAMES=()

for g in "${GAME_ARR[@]}"; do
  mkdir -p "/opt/ck/${g}"
  if [[ "$g" == "tressette" ]]; then
    SCRIPT="scripts/trainTressetteMaestroRl.ts"
  elif [[ "$g" == "bisca" ]]; then
    SCRIPT="scripts/trainBiscaMaestroRl.ts"
  elif [[ "$g" == "briscola" ]]; then
    SCRIPT="scripts/trainBriscolaMaestroRl.ts"
  else
    echo "Gioco non supportato: ${g}"
    false
  fi
  EXTRA_ARGS=""
  if [[ -n "$WARM_FROM_RUN" && ! -f "/opt/ck/${g}/state.json" ]]; then
    WARM_GCS="gs://${BUCKET}/runs/${WARM_FROM_RUN}/checkpoints/${g}"
    mkdir -p "/opt/ck/${g}/warm"
    echo "[$(date -Is)] Download warm-start weights per ${g} da ${WARM_GCS}..."
    if [[ "$g" == "briscola" ]]; then
      gcloud storage cp "${WARM_GCS}/pt/play_swa.pt" /opt/ck/briscola/warm/play_swa.pt || true
      gcloud storage cp "${WARM_GCS}/pt/auction_swa.pt" /opt/ck/briscola/warm/auction_swa.pt || true
      gcloud storage cp "${WARM_GCS}/candidates/swa.json" /opt/ck/briscola/warm/swa.json || true
      if [[ -f /opt/ck/briscola/warm/play_swa.pt || -f /opt/ck/briscola/warm/auction_swa.pt || -f /opt/ck/briscola/warm/swa.json ]]; then
        EXTRA_ARGS="--warmStartDir=/opt/ck/briscola/warm"
      fi
    elif [[ "$g" == "bisca" ]]; then
      gcloud storage cp "${WARM_GCS}/weights/play_gen11.pt" /opt/ck/bisca/warm/play.pt || \
        gcloud storage cp "${WARM_GCS}/weights/play_gen10.pt" /opt/ck/bisca/warm/play.pt || true
      gcloud storage cp "${WARM_GCS}/weights/bid_gen11.pt" /opt/ck/bisca/warm/bid.pt || \
        gcloud storage cp "${WARM_GCS}/weights/bid_gen10.pt" /opt/ck/bisca/warm/bid.pt || true
      gcloud storage cp "${WARM_GCS}/candidates/gen11.json" /opt/ck/bisca/warm/cand.json || \
        gcloud storage cp "${WARM_GCS}/candidates/gen10.json" /opt/ck/bisca/warm/cand.json || true
      if [[ -f /opt/ck/bisca/warm/play.pt || -f /opt/ck/bisca/warm/bid.pt || -f /opt/ck/bisca/warm/cand.json ]]; then
        EXTRA_ARGS="--warmStartDir=/opt/ck/bisca/warm"
      fi
    elif [[ "$g" == "tressette" ]]; then
      gcloud storage cp "${WARM_GCS}/weights/q_gen11.pt" /opt/ck/tressette/warm/q.pt || \
        gcloud storage cp "${WARM_GCS}/weights/q_gen10.pt" /opt/ck/tressette/warm/q.pt || true
      gcloud storage cp "${WARM_GCS}/candidates/gen11.json" /opt/ck/tressette/warm/cand.json || \
        gcloud storage cp "${WARM_GCS}/candidates/gen10.json" /opt/ck/tressette/warm/cand.json || true
      if [[ -f /opt/ck/tressette/warm/q.pt || -f /opt/ck/tressette/warm/cand.json ]]; then
        EXTRA_ARGS="--warmStartDir=/opt/ck/tressette/warm"
      fi
    fi
    if [[ -n "$EXTRA_ARGS" ]]; then
      echo "[$(date -Is)] Warm-start ${g} pronto (${EXTRA_ARGS})."
    else
      echo "[$(date -Is)] ATTENZIONE: nessun artefatto warm-start trovato in ${WARM_GCS}, proseguo con pesi base."
    fi
  fi
  echo "[$(date -Is)] Avvio training ${g} (workers=${W}, profile=${PROFILE}, trainer=torch${EXTRA_ARGS:+ ${EXTRA_ARGS}})..."
  # shellcheck disable=SC2086
  node node_modules/tsx/dist/cli.mjs "$SCRIPT" \
    --profile="$PROFILE" \
    --trainer=torch \
    --workers="$W" \
    --checkpointDir="/opt/ck/${g}" \
    $EXTRA_ARGS \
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

for g in "${GAME_ARR[@]}"; do
  echo "[$(date -Is)] Avvio evaluation ${g} (workers=${NPROC}, profile=${PROFILE})..."
  if [[ "$g" == "briscola" ]]; then
    node node_modules/tsx/dist/cli.mjs scripts/benchBriscolaMaestro.ts \
      --mode=evalAll \
      --checkpointDir="/opt/ck/${g}" \
      --workers="$NPROC" \
      --profile="$PROFILE" >> "/opt/ck/${g}/eval.log" 2>&1
  else
    node node_modules/tsx/dist/cli.mjs scripts/maestroEvalAll.ts \
      --game="$g" \
      --checkpointDir="/opt/ck/${g}" \
      --workers="$NPROC" \
      --profile="$PROFILE" >> "/opt/ck/${g}/eval.log" 2>&1
  fi
  echo "[$(date -Is)] Evaluation ${g} completata."
done

for g in "${GAME_ARR[@]}"; do
  echo "[$(date -Is)] Avvio tuning ${g} (workers=${NPROC}, profile=${PROFILE})..."
  if [[ "$g" == "briscola" ]]; then
    node node_modules/tsx/dist/cli.mjs scripts/benchBriscolaMaestro.ts \
      --mode=tune \
      --checkpointDir="/opt/ck/${g}" \
      --outDir="/opt/ck/tuning" \
      --workers="$NPROC" \
      --profile="$PROFILE" >> "/opt/ck/tuning/${g}.log" 2>&1
  else
    node node_modules/tsx/dist/cli.mjs scripts/tuneMaestroParams.ts \
      --game="$g" \
      --checkpointDir="/opt/ck/${g}" \
      --outDir="/opt/ck/tuning" \
      --workers="$NPROC" \
      --profile="$PROFILE" >> "/opt/ck/tuning/${g}.log" 2>&1
  fi
  echo "[$(date -Is)] Tuning ${g} completato."
done

for g in "${GAME_ARR[@]}"; do
  echo "[$(date -Is)] Avvio calibrazione ELO/personalità ${g} (workers=${NPROC}, profile=${PROFILE})..."
  if [[ "$g" == "briscola" ]]; then
    node node_modules/tsx/dist/cli.mjs scripts/benchBriscolaMaestro.ts \
      --mode=calibrate \
      --checkpointDir="/opt/ck/${g}" \
      --tuneFile="/opt/ck/tuning/${g}_tune.json" \
      --outDir="/opt/ck/calibration" \
      --workers="$NPROC" \
      --profile="$PROFILE" >> "/opt/ck/calibration/${g}.log" 2>&1
  else
    node node_modules/tsx/dist/cli.mjs scripts/calibrateEloPersonalities.ts \
      --game="$g" \
      --checkpointDir="/opt/ck/${g}" \
      --tuneFile="/opt/ck/tuning/${g}_tune.json" \
      --outDir="/opt/ck/calibration" \
      --workers="$NPROC" \
      --profile="$PROFILE" >> "/opt/ck/calibration/${g}.log" 2>&1
  fi
  echo "[$(date -Is)] Calibrazione ${g} completata."
done

echo "[$(date -Is)] Sincronizzazione finale checkpoint e log..."
sync_checkpoints

DONE_TS="$(date -Is)"
for g in "${GAME_ARR[@]}"; do
  printf '%s\n' "$DONE_TS" | gcloud storage cp - "${GCS_BASE}/PIPELINE_DONE_${g}"
done

if gcloud storage ls "${GCS_BASE}/PIPELINE_DONE_tressette" >/dev/null 2>&1 && \
   gcloud storage ls "${GCS_BASE}/PIPELINE_DONE_bisca" >/dev/null 2>&1; then
  printf '%s\n' "$DONE_TS" | gcloud storage cp - "${GCS_BASE}/PIPELINE_DONE"
fi

echo "=== [$(date -Is)] PIPELINE COMPLETATA ==="
trap - ERR
self_delete
