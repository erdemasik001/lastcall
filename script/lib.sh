# Shared helpers for deploy scripts. Source from repo root: `source script/lib.sh` (bash only).
# Never echo MNEMONIC / private keys.

if [ -z "${BASH_VERSION:-}" ]; then
  echo "script/lib.sh requires bash. From zsh use: bash -c 'source script/lib.sh && load_env && ...'" >&2
  return 1 2>/dev/null || exit 1
fi

# Loads .env without `source` (unquoted mnemonics with spaces would break bash). Existing env vars win.
load_env() {
  local file="${1:-.env}" line key val
  [[ -f "$file" ]] || { echo "note: $file not found, using shell environment only" >&2; return 0; }
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" == *=* ]] || continue
    key="${line%%=*}"
    key="$(printf '%s' "$key" | tr -d '[:space:]')"
    val="${line#*=}"
    if [[ "$val" =~ ^[[:space:]]*\"(.*)\"[[:space:]]*(#.*)?$ ]]; then
      val="${BASH_REMATCH[1]}"
    elif [[ "$val" =~ ^[[:space:]]*\'(.*)\'[[:space:]]*(#.*)?$ ]]; then
      val="${BASH_REMATCH[1]}"
    else
      val="$(printf '%s' "$val" | sed -e 's/[[:space:]]#.*$//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    fi
    if [[ -z "${!key:-}" ]]; then export "$key=$val"; fi
  done < "$file"
}

require() {
  local n
  for n in "$@"; do
    [[ -n "${!n:-}" ]] || { echo "missing required env var $n" >&2; exit 1; }
  done
}

# json_get <file> <jq path>  → value or empty
json_get() {
  jq -r "$2 // empty" "$1"
}

# json_set <file> <jq path> <string value>
json_set() {
  local tmp
  tmp="$(mktemp)"
  jq --arg v "$3" "$2 = \$v" "$1" > "$tmp" && mv "$tmp" "$1"
}

# deploy <rpc> <path:Contract> [forge create args...]  → prints forge's JSON line ({deployer,deployedTo,transactionHash})
# Put --constructor-args LAST in the extra args.
deploy() {
  local rpc="$1" id="$2" out errf
  shift 2
  errf="$(mktemp)"
  if ! out="$(forge create "$id" --rpc-url "$rpc" --mnemonic "$MNEMONIC" --mnemonic-index 0 \
    ${BROADCAST_FLAG---broadcast} --json "$@" 2>"$errf")"; then
    grep -v '^warning\|^ *[│╭╰├┃┏┗]\|^ *$' "$errf" >&2 || cat "$errf" >&2
    rm -f "$errf"
    return 1
  fi
  rm -f "$errf"
  printf '%s' "$out" | jq -ce 'select(.deployedTo != null)' | tail -1
}

# send <rpc> <to> <sig> [args...]  → prints tx hash
send() {
  local rpc="$1"
  shift
  cast send "$@" --rpc-url "$rpc" --mnemonic "$MNEMONIC" --mnemonic-index 0 --json | jq -r .transactionHash
}

log() { printf '\033[2m%s\033[0m %s\n' "$(date +%H:%M:%S)" "$*"; }
