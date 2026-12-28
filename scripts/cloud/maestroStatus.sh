#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="biscahub-training"
BUCKET="${PROJECT_ID}-maestro"
RUN_ID="${RUN_ID:-r3}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CACHE_DIR="${HOME}/.cache/biscahub-maestro-vsprod"

MODE="dashboard"
WATCH_SEC=120
DO_VS_PROD=0
FORCE_VS_PROD=0
SUM_VS_PROD=0
EVEN_VS_PROD=0
PLAYERS_MODE=4
GAME_FILTER=""
BOARDS_OVERRIDE=""
COLOR_FLAG=""
VS_TARGET=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --raw)
      MODE="raw"
      shift
      ;;
    --vs-prod|--prod)
      DO_VS_PROD=1
      shift
      ;;
    --vs-prod-all|--prodall)
      DO_VS_PROD=1
      FORCE_VS_PROD=1
      shift
      ;;
    --vs-prod-sum|--prodsum)
      DO_VS_PROD=1
      SUM_VS_PROD=1
      shift
      ;;
    --vs-prod-even|--prodeven)
      DO_VS_PROD=1
      EVEN_VS_PROD=1
      shift
      ;;
    --6p)
      DO_VS_PROD=1
      PLAYERS_MODE=6
      shift
      ;;
    --game)
      if [[ $# -ge 2 && ( "$2" == "tressette" || "$2" == "bisca" ) ]]; then
        GAME_FILTER="$2"
        shift 2
      else
        echo "Errore: --game richiede 'tressette' oppure 'bisca'." >&2
        exit 2
      fi
      ;;
    --game=*)
      GAME_FILTER="${1#--game=}"
      if [[ "$GAME_FILTER" != "tressette" && "$GAME_FILTER" != "bisca" ]]; then
        echo "Errore: --game richiede 'tressette' oppure 'bisca'." >&2
        exit 2
      fi
      shift
      ;;
    --run)
      if [[ $# -ge 2 ]]; then
        RUN_ID="$2"
        shift 2
      else
        echo "Errore: --run richiede un identificatore (es. r2 o '' per Round 1)." >&2
        exit 2
      fi
      ;;
    --run=*)
      RUN_ID="${1#--run=}"
      shift
      ;;
    --vs)
      if [[ $# -ge 2 && ( "$2" == "both" || "$2" == "v3" || "$2" == "prevm" ) ]]; then
        VS_TARGET="$2"
        shift 2
      else
        echo "Errore: --vs richiede 'both', 'v3' oppure 'prevm'." >&2
        exit 2
      fi
      ;;
    --vs=*)
      VS_TARGET="${1#--vs=}"
      if [[ "$VS_TARGET" != "both" && "$VS_TARGET" != "v3" && "$VS_TARGET" != "prevm" ]]; then
        echo "Errore: --vs richiede 'both', 'v3' oppure 'prevm'." >&2
        exit 2
      fi
      shift
      ;;
    --color)
      COLOR_FLAG="--color"
      shift
      ;;
    --no-color)
      COLOR_FLAG="--no-color"
      shift
      ;;
    --boards)
      if [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]]; then
        BOARDS_OVERRIDE="$2"
        shift 2
      else
        echo "Errore: --boards richiede un numero intero." >&2
        exit 2
      fi
      ;;
    --boards=*)
      BOARDS_OVERRIDE="${1#--boards=}"
      if ! [[ "$BOARDS_OVERRIDE" =~ ^[0-9]+$ ]] || [[ "$BOARDS_OVERRIDE" -lt 2 ]]; then
        echo "Errore: --boards richiede un numero intero >= 2." >&2
        exit 2
      fi
      shift
      ;;
    --watch)
      MODE="watch"
      if [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]]; then
        WATCH_SEC="$2"
        shift 2
      else
        shift
      fi
      ;;
    --watch=*)
      MODE="watch"
      WATCH_SEC="${1#--watch=}"
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Uso: bash scripts/cloud/maestroStatus.sh [opzioni]

Opzioni:
  (nessuna)       Mostra dashboard compatta colorata con %, storico gen-per-gen ed ETA
  --prod          Sfida dal vivo solo le nuove generazioni (nel Round 2: sia vs v3 sia vs pre-VM)
                  (alias: --vs-prod; usa la cache locale)
  --prodsum       Aggiunge nuove partite e le SOMMA alla cache esistente riducendo il margine
                  (alias: --vs-prod-sum)
  --prodeven      Simula e somma solo i board mancanti per portare tutte le gen a parità
                  (alias: --vs-prod-even; usa il max attuale o --boards=N)
  --prodall       Risimula da zero baseline e tutte le generazioni senza cache
                  (alias: --vs-prod-all)
  --vs=MODO       Seleziona l'avversario nei test live: both (default Round 2), v3, prevm
  --6p            Testa/accumula sfide su tavoli da 6 giocatori
                  (combinabile con --prod, --prodsum, --prodeven, --prodall, --game, --vs)
  --game=GIOCO    Filtra i test live solo su 'tressette' oppure 'bisca'
  --run=ID        Seleziona il run GCS (default: r2; passa --run= per Round 1)
  --boards=N      Forza il numero di board per i test live
                  (default 4p: 24 tressette, 80 bisca | default 6p: 16 tressette, 40 bisca)
  --watch [sec]   Aggiorna automaticamente ogni N secondi (default: 120, min: 15)
  --color         Forza i colori nel terminale
  --no-color      Disattiva i colori nel terminale
  --raw           Mostra la coda grezza dei log (utile per debug)
  -h, --help      Mostra questo messaggio
EOF
      exit 0
      ;;
    *)
      echo "Opzione non riconosciuta: $1 (usa --help)" >&2
      exit 2
      ;;
  esac
done

if ! [[ "$WATCH_SEC" =~ ^[0-9]+$ ]] || [[ "$WATCH_SEC" -lt 15 ]]; then
  WATCH_SEC=15
fi

if [[ -n "$RUN_ID" ]]; then
  GCS_BASE="gs://${BUCKET}/runs/${RUN_ID}"
  CACHE_DIR="${HOME}/.cache/biscahub-maestro-vsprod-${RUN_ID}"
  if [[ -z "$VS_TARGET" ]]; then
    VS_TARGET="both"
  fi
else
  GCS_BASE="gs://${BUCKET}"
  CACHE_DIR="${HOME}/.cache/biscahub-maestro-vsprod"
  if [[ -z "$VS_TARGET" ]]; then
    VS_TARGET="v3"
  fi
fi

if command -v python3 >/dev/null 2>&1; then
  PY_BIN="python3"
elif command -v python >/dev/null 2>&1; then
  PY_BIN="python"
else
  PY_BIN=""
fi

run_vs_prod_sync() {
  if [[ -z "$PY_BIN" ]]; then
    echo "ERRORE: python3 necessario per --prod." >&2
    return 1
  fi
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "ERRORE: node e npm sono necessari per --prod." >&2
    return 1
  fi

  if [[ ! -f "${REPO_DIR}/node_modules/tsx/dist/cli.mjs" ]]; then
    echo "Installazione dipendenze locali in ${REPO_DIR} (solo la prima volta)..."
    (cd "$REPO_DIR" && npm install --no-audit --no-fund)
  fi

  if ! (cd "$REPO_DIR" && node node_modules/tsx/dist/cli.mjs -e "process.exit(0)" >/dev/null 2>&1); then
    if [[ -f "${REPO_DIR}/node_modules/esbuild/install.js" ]]; then
      echo "Attivazione esbuild..."
      (cd "$REPO_DIR" && node node_modules/esbuild/install.js)
    fi
  fi

  mkdir -p "$CACHE_DIR"
  local tmp_cand_dir
  tmp_cand_dir="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp_cand_dir'; trap - RETURN" RETURN

  local workers
  workers="$(nproc 2>/dev/null || echo 2)"
  if [[ "$workers" -gt 4 ]]; then workers=4; fi
  if [[ "$workers" -lt 1 ]]; then workers=1; fi

  local games_to_run=("tressette" "bisca")
  if [[ -n "$GAME_FILTER" ]]; then
    games_to_run=("$GAME_FILTER")
  fi

  local opponents=()
  if [[ "$VS_TARGET" == "both" ]]; then
    opponents=("v3" "prevm")
  else
    opponents=("$VS_TARGET")
  fi

  local has_v3=0
  for o in "${opponents[@]}"; do
    if [[ "$o" == "v3" ]]; then has_v3=1; fi
  done

  local v3_label="Maestro pre-VM"
  if [[ -n "$RUN_ID" ]]; then
    v3_label="Maestro v3 (R1)"
  fi

  for g in "${games_to_run[@]}"; do
    local base_seed prod_boards boards weights_rel ai_rel v3_ver
    if [[ "$PLAYERS_MODE" -eq 6 ]]; then
      if [[ "$g" == "tressette" ]]; then
        base_seed=870001
        boards="${BOARDS_OVERRIDE:-16}"
      else
        base_seed=880001
        boards="${BOARDS_OVERRIDE:-40}"
      fi
      prod_boards=0
    else
      if [[ "$g" == "tressette" ]]; then
        base_seed=770001
        if [[ "$EVEN_VS_PROD" -eq 1 ]]; then
          prod_boards=24
        else
          prod_boards="${BOARDS_OVERRIDE:-24}"
        fi
        boards="${BOARDS_OVERRIDE:-24}"
      else
        base_seed=780001
        if [[ "$EVEN_VS_PROD" -eq 1 ]]; then
          prod_boards=60
        else
          prod_boards="${BOARDS_OVERRIDE:-60}"
        fi
        boards="${BOARDS_OVERRIDE:-80}"
      fi
    fi

    if [[ "$g" == "tressette" ]]; then
      weights_rel="src/games/tressette/tressetteRlWeights.ts"
      ai_rel="src/games/tressette/tressetteMaestroAi.ts"
    else
      weights_rel="src/games/bisca/biscaMaestroRlWeights.ts"
      ai_rel="src/games/bisca/biscaMaestroAi.ts"
    fi

    v3_ver=""
    local weights_path="${REPO_DIR}/${weights_rel}"
    local ai_path="${REPO_DIR}/${ai_rel}"
    if [[ -f "$weights_path" && -f "$ai_path" ]]; then
      v3_ver="$("$PY_BIN" - "$weights_path" "$ai_path" <<'PY'
import hashlib, sys
h = hashlib.sha256()
for p in sys.argv[1:]:
    h.update(open(p, "rb").read())
print(h.hexdigest()[:12])
PY
)"
    fi

    # Baseline ELO Maestro v3 (R1) vs Avanzato=2000 (solo 4p, quando 'v3' è richiesto)
    if [[ "$PLAYERS_MODE" -eq 4 && "$has_v3" -eq 1 && -n "$v3_ver" ]]; then
      local prod_seed_file="${CACHE_DIR}/${g}_seed.txt"
      local prod_base_seed
      if [[ "$FORCE_VS_PROD" -eq 1 || "$SUM_VS_PROD" -eq 1 ]]; then
        prod_base_seed="$(( base_seed + ($(date +%s) % 50000) + 1 ))"
      elif [[ -f "$prod_seed_file" ]] && [[ "$(cat "$prod_seed_file" 2>/dev/null || true)" =~ ^[0-9]+$ ]]; then
        prod_base_seed="$(cat "$prod_seed_file")"
      else
        prod_base_seed="$base_seed"
      fi
      local prod_seed=$(( prod_base_seed + 998 ))

      local prod_json="${CACHE_DIR}/${g}_prod_elo.json"
      local prod_ver_file="${CACHE_DIR}/${g}_prod_elo.ver"
      local prod_ver="${prod_boards}:${v3_ver}"
      local cached_prod_ver=""
      if [[ -f "$prod_ver_file" ]]; then
        cached_prod_ver="$(cat "$prod_ver_file" 2>/dev/null || true)"
      fi
      if [[ "$FORCE_VS_PROD" -eq 1 || "$SUM_VS_PROD" -eq 1 || ! -s "$prod_json" || "$cached_prod_ver" != "$prod_ver" ]]; then
        local prod_action="Misurazione"
        if [[ "$SUM_VS_PROD" -eq 1 && -s "$prod_json" ]]; then
          prod_action="Aggiunta partite"
        fi
        echo "${prod_action} baseline ELO ${v3_label} per ${g} (+${prod_boards} board vs Avanzato=2000)..."
        local batch_prod="${tmp_cand_dir}/${g}_prod_batch.json"
        (
          cd "$REPO_DIR"
          node node_modules/tsx/dist/cli.mjs scripts/benchMaestro.ts \
            --game="$g" \
            --mode=vsAvanzato \
            --players=4 \
            --boards="$prod_boards" \
            --seed="$prod_seed" \
            --env=worker \
            --workers="$workers" \
            --json="$batch_prod" >/dev/null
        )
        if [[ "$SUM_VS_PROD" -eq 1 && -s "$prod_json" ]]; then
          "$PY_BIN" "${SCRIPT_DIR}/maestroStatusRender.py" --merge-bench "$prod_json" "$batch_prod" "$prod_seed"
        else
          mv "$batch_prod" "$prod_json"
        fi
        printf '%s\n' "$prod_ver" >"$prod_ver_file"
      fi
    fi

    # Recupera candidati GCS una volta sola (non fare continue prima del baseline v3 vs pre-VM)
    local list_out=""
    local ls_file="${tmp_cand_dir}/${g}_cands.txt"
    if gcloud storage ls -l "${GCS_BASE}/checkpoints/${g}/candidates/" >"$ls_file" 2>/dev/null; then
      list_out="$("$PY_BIN" - "$ls_file" "$v3_ver" <<'PY'
import re, sys
p = sys.argv[1]
v3_ver = sys.argv[2].strip() if len(sys.argv) > 2 else ""
full_re = re.compile(r"^\s*(\d+)\s+(\S+)\s+(gs://\S+/gen(\d+)\.json)\s*$")
fallback_re = re.compile(r"(gs://\S+/gen(\d+)\.json)")
rows = []
with open(p, encoding="utf-8", errors="replace") as f:
    for line in f:
        s = line.strip()
        if not s or s.startswith("TOTAL:"):
            continue
        m = full_re.match(s)
        if m:
            size, updated, url, gen = m.group(1), m.group(2), m.group(3), int(m.group(4))
            ver = f"{size}:{updated}:{v3_ver}" if v3_ver else f"{size}:{updated}"
            rows.append((gen, url, ver))
            continue
        mf = fallback_re.search(s)
        if mf:
            url, gen = mf.group(1), int(mf.group(2))
            ver = f"0:{v3_ver}" if v3_ver else "0"
            rows.append((gen, url, ver))
for gen, url, ver in sorted(rows):
    print(f"{gen}\t{url}\t{ver}")
PY
)"
    fi

    if [[ -z "$list_out" ]]; then
      echo "Nessun candidato ancora presente su GCS per ${g}."
    fi

    for opp in "${opponents[@]}"; do
      local key_prefix opp_label opp_args=() seed_file seed
      if [[ "$opp" == "prevm" ]]; then
        if [[ "$PLAYERS_MODE" -eq 6 ]]; then
          key_prefix="${g}_prevm_6p"
        else
          key_prefix="${g}_prevm"
        fi
        opp_label="Maestro pre-VM"
        opp_args=("--opponent=prevm")
      else
        if [[ "$PLAYERS_MODE" -eq 6 ]]; then
          key_prefix="${g}_6p"
        else
          key_prefix="${g}"
        fi
        opp_label="$v3_label"
        opp_args=()
      fi

      seed_file="${CACHE_DIR}/${key_prefix}_seed.txt"
      if [[ "$FORCE_VS_PROD" -eq 1 || "$SUM_VS_PROD" -eq 1 ]]; then
        seed="$(( base_seed + ($(date +%s) % 50000) + 1 ))"
        if [[ "$FORCE_VS_PROD" -eq 1 ]]; then
          printf '%s\n' "$seed" >"$seed_file"
        fi
      elif [[ -f "$seed_file" ]] && [[ "$(cat "$seed_file" 2>/dev/null || true)" =~ ^[0-9]+$ ]]; then
        seed="$(cat "$seed_file")"
      else
        seed="$base_seed"
      fi

      local v3_base_ver=""
      if [[ "$opp" == "prevm" && -n "$v3_ver" ]]; then
        v3_base_ver="$v3_ver"
      fi

      if [[ "$EVEN_VS_PROD" -eq 1 ]]; then
        if [[ -z "$list_out" && -z "$v3_base_ver" ]]; then
          continue
        fi
        local plan_out
        plan_out="$("$PY_BIN" - "$CACHE_DIR" "$key_prefix" "$boards" "$BOARDS_OVERRIDE" "$base_seed" "$seed_file" "$list_out" "$v3_base_ver" <<'PY'
import json, pathlib, sys, time

cache_dir = pathlib.Path(sys.argv[1])
key_prefix = sys.argv[2]
default_boards = int(sys.argv[3])
override_raw = sys.argv[4].strip()
base_seed = int(sys.argv[5])
seed_file = pathlib.Path(sys.argv[6])
list_out = sys.argv[7]
v3_base_ver = sys.argv[8].strip()

used_seeds = set()
if seed_file.is_file():
    try:
        raw_s = seed_file.read_text(encoding="utf-8", errors="replace").strip()
        if raw_s.isdigit():
            used_seeds.add(int(raw_s))
    except Exception:
        pass

raw_entries = []
if v3_base_ver:
    raw_entries.append((0, "V3_BASE", v3_base_ver))
for line in list_out.splitlines():
    if not line.strip():
        continue
    parts = line.split("\t")
    if len(parts) < 3:
        continue
    raw_entries.append((int(parts[0]), parts[1], parts[2]))

items = []
for gen, url, ver in raw_entries:
    if gen == 0:
        out_json = cache_dir / f"{key_prefix}_v3.json"
        out_ver = cache_dir / f"{key_prefix}_v3.ver"
    else:
        out_json = cache_dir / f"{key_prefix}_gen{gen}.json"
        out_ver = cache_dir / f"{key_prefix}_gen{gen}.ver"
    cur_boards = 0
    ver_ok = True
    if out_ver.is_file():
        try:
            cached_ver = out_ver.read_text(encoding="utf-8", errors="replace").strip()
            ver_ok = (cached_ver == ver)
        except Exception:
            ver_ok = False
    if ver_ok and out_json.is_file():
        try:
            obj = json.loads(out_json.read_text(encoding="utf-8", errors="replace"))
            if isinstance(obj, dict) and obj.get("score") is not None:
                cur_boards = int(obj.get("boards") or 0)
                if isinstance(obj.get("runs"), list):
                    for r in obj["runs"]:
                        if isinstance(r, dict) and r.get("seed") is not None:
                            used_seeds.add(int(r["seed"]))
                elif obj.get("seed") is not None:
                    used_seeds.add(int(obj["seed"]))
        except Exception:
            cur_boards = 0
    items.append((gen, url, ver, cur_boards))

if override_raw:
    target_boards = int(override_raw)
else:
    max_cur = max((it[3] for it in items), default=0)
    target_boards = max_cur if max_cur > 0 else default_boards

now_i = int(time.time())
for gen, url, ver, cur_boards in items:
    missing = max(0, target_boards - cur_boards)
    gen_seed = base_seed + ((now_i + gen * 1009 + cur_boards * 37) % 49999) + 1
    while gen_seed in used_seeds:
        gen_seed = base_seed + (((gen_seed - base_seed - 1) + 997) % 49999) + 1
    used_seeds.add(gen_seed)
    print(f"{gen}\t{url}\t{ver}\t{cur_boards}\t{missing}\t{target_boards}\t{gen_seed}")
PY
)"
        local any_ran=0
        local last_target="$boards"
        while IFS=$'\t' read -r gen url ver cur_boards missing target_boards gen_seed; do
          [[ -z "$gen" || -z "$url" ]] && continue
          last_target="$target_boards"
          if [[ "$missing" -le 0 ]]; then
            continue
          fi
          any_ran=1
          local out_json out_ver batch_json item_lbl
          if [[ "$gen" -eq 0 ]]; then
            out_json="${CACHE_DIR}/${key_prefix}_v3.json"
            out_ver="${CACHE_DIR}/${key_prefix}_v3.ver"
            batch_json="${tmp_cand_dir}/${key_prefix}_v3_batch.json"
            item_lbl="v3 (R1)"
            if [[ "$cur_boards" -gt 0 ]]; then
              echo "Pareggio (+${missing}b -> ${target_boards}b) ${g} ${PLAYERS_MODE}p ${item_lbl} vs ${opp_label} (${workers} workers)..."
            else
              echo "Test live (0 -> ${target_boards}b) ${g} ${PLAYERS_MODE}p ${item_lbl} vs ${opp_label} (${workers} workers)..."
            fi
            (
              cd "$REPO_DIR"
              node node_modules/tsx/dist/cli.mjs scripts/benchMaestro.ts \
                --game="$g" \
                --mode=h2h \
                ${opp_args[@]+"${opp_args[@]}"} \
                --players="$PLAYERS_MODE" \
                --boards="$missing" \
                --seed="$gen_seed" \
                --env=worker \
                --workers="$workers" \
                --json="$batch_json" >/dev/null
            )
          else
            out_json="${CACHE_DIR}/${key_prefix}_gen${gen}.json"
            out_ver="${CACHE_DIR}/${key_prefix}_gen${gen}.ver"
            batch_json="${tmp_cand_dir}/${key_prefix}_gen${gen}_batch.json"
            local cand_file="${tmp_cand_dir}/${g}_gen${gen}.json"
            item_lbl="Gen ${gen}"
            if [[ "$cur_boards" -gt 0 ]]; then
              echo "Pareggio (+${missing}b -> ${target_boards}b) ${g} ${PLAYERS_MODE}p ${item_lbl} vs ${opp_label} (${workers} workers)..."
            else
              echo "Test live (0 -> ${target_boards}b) ${g} ${PLAYERS_MODE}p ${item_lbl} vs ${opp_label} (${workers} workers)..."
            fi
            if [[ ! -s "$cand_file" ]]; then
              gcloud storage cp "$url" "$cand_file" >/dev/null
            fi
            (
              cd "$REPO_DIR"
              node node_modules/tsx/dist/cli.mjs scripts/benchMaestro.ts \
                --game="$g" \
                --mode=h2h \
                ${opp_args[@]+"${opp_args[@]}"} \
                --candidate="$cand_file" \
                --players="$PLAYERS_MODE" \
                --boards="$missing" \
                --seed="$gen_seed" \
                --env=worker \
                --workers="$workers" \
                --json="$batch_json" >/dev/null
            )
          fi
          if [[ "$cur_boards" -gt 0 && -s "$out_json" ]]; then
            "$PY_BIN" "${SCRIPT_DIR}/maestroStatusRender.py" --merge-bench "$out_json" "$batch_json" "$gen_seed"
          else
            mv "$batch_json" "$out_json"
          fi
          printf '%s\n' "$ver" >"$out_ver"
        done <<< "$plan_out"
        if [[ "$any_ran" -eq 0 ]]; then
          echo "${g} ${PLAYERS_MODE}p vs ${opp_label}: già allineato a ${last_target} board."
        fi
      else
        # Baseline v3 (R1) vs Maestro pre-VM
        if [[ -n "$v3_base_ver" ]]; then
          local base_json="${CACHE_DIR}/${key_prefix}_v3.json"
          local base_ver_file="${CACHE_DIR}/${key_prefix}_v3.ver"
          local cached_base_ver=""
          if [[ -f "$base_ver_file" ]]; then
            cached_base_ver="$(cat "$base_ver_file" 2>/dev/null || true)"
          fi
          if [[ "$FORCE_VS_PROD" -eq 1 || "$SUM_VS_PROD" -eq 1 || ! -s "$base_json" || "$cached_base_ver" != "$v3_base_ver" ]]; then
            local batch_base="${tmp_cand_dir}/${key_prefix}_v3_batch.json"
            local base_lbl="Test live"
            if [[ "$SUM_VS_PROD" -eq 1 && -s "$base_json" ]]; then
              base_lbl="Somma (+${boards}b)"
            fi
            echo "${base_lbl} ${g} ${PLAYERS_MODE}p v3 (R1) vs ${opp_label} (${boards} board, ${workers} workers)..."
            (
              cd "$REPO_DIR"
              node node_modules/tsx/dist/cli.mjs scripts/benchMaestro.ts \
                --game="$g" \
                --mode=h2h \
                ${opp_args[@]+"${opp_args[@]}"} \
                --players="$PLAYERS_MODE" \
                --boards="$boards" \
                --seed="$seed" \
                --env=worker \
                --workers="$workers" \
                --json="$batch_base" >/dev/null
            )
            if [[ "$SUM_VS_PROD" -eq 1 && -s "$base_json" ]]; then
              "$PY_BIN" "${SCRIPT_DIR}/maestroStatusRender.py" --merge-bench "$base_json" "$batch_base" "$seed"
            else
              mv "$batch_base" "$base_json"
            fi
            printf '%s\n' "$v3_base_ver" >"$base_ver_file"
          fi
        fi

        if [[ -z "$list_out" ]]; then
          continue
        fi

        while IFS=$'\t' read -r gen url ver; do
          [[ -z "$gen" || -z "$url" ]] && continue
          local out_json="${CACHE_DIR}/${key_prefix}_gen${gen}.json"
          local out_ver="${CACHE_DIR}/${key_prefix}_gen${gen}.ver"
          local cached_ver=""
          if [[ -f "$out_ver" ]]; then
            cached_ver="$(cat "$out_ver" 2>/dev/null || true)"
          fi
          if [[ "$FORCE_VS_PROD" -eq 0 && "$SUM_VS_PROD" -eq 0 && -s "$out_json" && "$cached_ver" == "$ver" ]]; then
            continue
          fi

          local cand_file="${tmp_cand_dir}/${g}_gen${gen}.json"
          local batch_json="${tmp_cand_dir}/${key_prefix}_gen${gen}_batch.json"
          local label_mode="Test live"
          if [[ "$SUM_VS_PROD" -eq 1 && -s "$out_json" ]]; then
            label_mode="Somma (+${boards}b)"
          fi
          echo "${label_mode} ${g} ${PLAYERS_MODE}p Gen ${gen} vs ${opp_label} (${boards} board, ${workers} workers)..."
          if [[ ! -s "$cand_file" ]]; then
            gcloud storage cp "$url" "$cand_file" >/dev/null
          fi
          (
            cd "$REPO_DIR"
            node node_modules/tsx/dist/cli.mjs scripts/benchMaestro.ts \
              --game="$g" \
              --mode=h2h \
              ${opp_args[@]+"${opp_args[@]}"} \
              --candidate="$cand_file" \
              --players="$PLAYERS_MODE" \
              --boards="$boards" \
              --seed="$seed" \
              --env=worker \
              --workers="$workers" \
              --json="$batch_json" >/dev/null
          )
          if [[ "$SUM_VS_PROD" -eq 1 && -s "$out_json" ]]; then
            "$PY_BIN" "${SCRIPT_DIR}/maestroStatusRender.py" --merge-bench "$out_json" "$batch_json" "$seed"
          else
            mv "$batch_json" "$out_json"
          fi
          printf '%s\n' "$ver" >"$out_ver"
        done <<< "$list_out"
      fi
    done
  done
  FORCE_VS_PROD=0
  SUM_VS_PROD=0
}

run_raw() {
  echo "=== VM attive su ${PROJECT_ID} ==="
  gcloud compute instances list --project="$PROJECT_ID"

  echo ""
  echo "=== Ultimo stato pipeline (${RUN_ID:-legacy}) ==="
  if gcloud storage ls "${GCS_BASE}/PIPELINE_DONE" >/dev/null 2>&1; then
    echo "PIPELINE_DONE: $(gcloud storage cat "${GCS_BASE}/PIPELINE_DONE")"
  else
    echo "PIPELINE_DONE: non ancora presente"
  fi

  echo ""
  echo "=== Ultime 40 righe maestro.log ==="
  gcloud storage cat "${GCS_BASE}/logs/maestro.log" 2>/dev/null | tail -n 40 || echo "(log non ancora disponibile)"

  echo ""
  echo "=== Stato checkpoint giochi ==="
  for g in tressette bisca; do
    if gcloud storage ls "${GCS_BASE}/checkpoints/${g}/state.json" >/dev/null 2>&1; then
      echo "--- ${g}/state.json ---"
      gcloud storage cat "${GCS_BASE}/checkpoints/${g}/state.json"
      echo ""
    fi
    if gcloud storage ls "${GCS_BASE}/checkpoints/${g}/train.log" >/dev/null 2>&1; then
      echo "--- ${g}/train.log (ultime 20 righe) ---"
      gcloud storage cat "${GCS_BASE}/checkpoints/${g}/train.log" | tail -n 20
      echo ""
    fi
    if gcloud storage ls "${GCS_BASE}/checkpoints/${g}/eval.log" >/dev/null 2>&1; then
      echo "--- ${g}/eval.log (ultime 15 righe) ---"
      gcloud storage cat "${GCS_BASE}/checkpoints/${g}/eval.log" | tail -n 15
      echo ""
    fi
  done

  if gcloud storage ls "${GCS_BASE}/checkpoints/tuning/" >/dev/null 2>&1; then
    echo "--- checkpoints/tuning/ ---"
    gcloud storage ls "${GCS_BASE}/checkpoints/tuning/"
    echo ""
  fi

  if gcloud storage ls "${GCS_BASE}/checkpoints/calibration/" >/dev/null 2>&1; then
    echo "--- checkpoints/calibration/ ---"
    gcloud storage ls "${GCS_BASE}/checkpoints/calibration/"
    echo ""
  fi
}

run_dashboard() {
  if [[ -z "$PY_BIN" ]]; then
    echo "AVVISO: python3 non trovato, ripiego sulla vista --raw." >&2
    run_raw
    return 0
  fi

  if [[ "$DO_VS_PROD" -eq 1 ]]; then
    run_vs_prod_sync
  fi

  local tmp_dir
  tmp_dir="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp_dir'; trap - RETURN" RETURN

  # Fetch read-only in parallelo
  gcloud compute instances list --project="$PROJECT_ID" --format=json >"${tmp_dir}/vms.json" 2>/dev/null &
  gcloud storage cat "${GCS_BASE}/PIPELINE_DONE" >"${tmp_dir}/pipeline_done.txt" 2>/dev/null &
  gcloud storage cat "${GCS_BASE}/PIPELINE_DONE_tressette" >"${tmp_dir}/pipeline_done_tressette.txt" 2>/dev/null &
  gcloud storage cat "${GCS_BASE}/PIPELINE_DONE_bisca" >"${tmp_dir}/pipeline_done_bisca.txt" 2>/dev/null &
  gcloud storage cat "${GCS_BASE}/logs/maestro.log" >"${tmp_dir}/maestro.log" 2>/dev/null &
  gcloud storage cat "${GCS_BASE}/logs/maestro_tressette.log" >"${tmp_dir}/maestro_tressette.log" 2>/dev/null &
  gcloud storage cat "${GCS_BASE}/logs/maestro_bisca.log" >"${tmp_dir}/maestro_bisca.log" 2>/dev/null &
  gcloud storage ls --json "${GCS_BASE}/logs/maestro.log" >"${tmp_dir}/maestro_log_meta.json" 2>/dev/null &

  for g in tressette bisca; do
    gcloud storage cat "${GCS_BASE}/checkpoints/${g}/state.json" >"${tmp_dir}/${g}_state.json" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/${g}/train.log" >"${tmp_dir}/${g}_train.log" 2>/dev/null &
    gcloud storage ls --json "${GCS_BASE}/checkpoints/${g}/train.log" >"${tmp_dir}/${g}_train_meta.json" 2>/dev/null &
    gcloud storage ls "${GCS_BASE}/checkpoints/${g}/shards/**" >"${tmp_dir}/${g}_shards.txt" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/${g}/eval.log" >"${tmp_dir}/${g}_eval.log" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/${g}/eval/report.json" >"${tmp_dir}/${g}_eval_report.json" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/tuning/${g}.log" >"${tmp_dir}/${g}_tune.log" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/tuning/${g}_tune.json" >"${tmp_dir}/${g}_tune.json" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/calibration/${g}.log" >"${tmp_dir}/${g}_calib.log" 2>/dev/null &
    gcloud storage cat "${GCS_BASE}/checkpoints/calibration/${g}_report.json" >"${tmp_dir}/${g}_calib_report.json" 2>/dev/null &
    if [[ -n "$RUN_ID" ]]; then
      gcloud storage cat "gs://${BUCKET}/checkpoints/${g}/eval/report.json" >"${tmp_dir}/${g}_prevm_eval_report.json" 2>/dev/null &
    fi
  done
  gcloud storage cat "${GCS_BASE}/checkpoints/tuning/tressette_oracle.json" >"${tmp_dir}/tressette_oracle.json" 2>/dev/null &

  wait || true

  local extra_args=("--run-id=${RUN_ID}")
  if [[ -d "$CACHE_DIR" ]]; then
    extra_args+=("--vs-prod-dir=${CACHE_DIR}")
  fi
  if [[ -n "$COLOR_FLAG" ]]; then
    extra_args+=("$COLOR_FLAG")
  fi

  "$PY_BIN" "${SCRIPT_DIR}/maestroStatusRender.py" "$tmp_dir" "${extra_args[@]}"

  if [[ -s "${tmp_dir}/pipeline_done.txt" ]]; then
    return 10
  fi
  return 0
}

if [[ "$MODE" == "raw" ]]; then
  run_raw
elif [[ "$MODE" == "watch" ]]; then
  while true; do
    if command -v clear >/dev/null 2>&1; then
      clear
    fi
    rc=0
    run_dashboard || rc=$?
    if [[ "$rc" -eq 10 ]]; then
      echo ""
      echo "Monitoraggio automatico terminato (PIPELINE_DONE rilevato)."
      exit 0
    fi
    echo ""
    echo "Prossimo aggiornamento tra ${WATCH_SEC}s (Ctrl+C per uscire)..."
    sleep "$WATCH_SEC"
  done
else
  rc=0
  run_dashboard || rc=$?
  if [[ "$rc" -eq 10 ]]; then
    exit 0
  fi
  exit "$rc"
fi
