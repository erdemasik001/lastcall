#!/usr/bin/env bash
# LastCall deploy (plan Section 7). Idempotent: any step whose address is already in deployments/testnet.json
# is skipped; wiring steps check on-chain state first.
#   1. Base:     MockUSDC → OutcomeOracle(reporter = idx0)
#   2. Unichain: MockUSDC → OutcomeOracle(reporter = idx0)
#   3. Lasna:    LastCallReactive(84532, oracleBase, 1301, oracleUni)   --value $RC_VALUE  (lREACT)
#   4. Base:     LastCallMarket(baseProxy, rc, oracleBase, usdcBase)     --value $MARKET_VALUE (ETH)
#   5. Unichain: LastCallMarket(uniProxy,  rc, oracleUni,  usdcUni)      --value $MARKET_VALUE (ETH)
#   6. Wire:     oracleBase.setMarket, oracleUni.setMarket, rc.setMarket(84532), rc.setMarket(1301)
#   7. Health:   npx tsx scripts/health.ts
# Lasna deploys use `forge create --broadcast` (never `forge script`).
# Run with bash (from zsh: `bash script/deploy.sh` or `./script/deploy.sh`).
set -euo pipefail
cd "$(dirname "$0")/.."
source script/lib.sh
load_env
require MNEMONIC

BASE_RPC="${BASE_SEPOLIA_RPC:-https://sepolia.base.org}"
UNI_RPC="${UNICHAIN_SEPOLIA_RPC:-https://sepolia.unichain.org}"
LASNA="${LASNA_RPC:-https://lasna-rpc.rnk.dev/}"
BASE_PROXY=0x476F44b11F5C942c58f4c8E3d0300E5710743585
UNI_PROXY=0x775c9B990ADe401060B78D0e98684eEf8d2466C1
RC_VALUE="${RC_VALUE:-5ether}"
MARKET_VALUE="${MARKET_VALUE:-0.005ether}"
OUT="${DEPLOY_OUT:-deployments/testnet.json}"

mkdir -p "$(dirname "$OUT")"
[[ -f "$OUT" ]] || cat > "$OUT" <<'JSON'
{
  "baseSepolia": { "chainId": 84532 },
  "unichainSepolia": { "chainId": 1301 },
  "lasna": { "chainId": 5318007 }
}
JSON

DEPLOYER="$(cast wallet address --mnemonic "$MNEMONIC" --mnemonic-index 0)"
log "deployer/reporter/owner $DEPLOYER"
log "balances: base $(cast balance "$DEPLOYER" --rpc-url "$BASE_RPC" --ether) | uni $(cast balance "$DEPLOYER" --rpc-url "$UNI_RPC" --ether) | lasna $(cast balance "$DEPLOYER" --rpc-url "$LASNA" --ether)"

forge build >/dev/null 2>&1 || forge build

# step <jq-key> <rpc> <path:Contract> [forge create args...]  → prints address (deploys only if missing)
step() {
  local key="$1" rpc="$2" id="$3" addr j
  shift 3
  addr="$(json_get "$OUT" "$key")"
  if [[ -z "$addr" ]]; then
    log "deploying ${id##*:} → $key …" >&2
    j="$(deploy "$rpc" "$id" "$@")" || return 1
    addr="$(jq -r .deployedTo <<<"$j")"
    json_set "$OUT" "$key" "$addr"
    json_set "$OUT" "${key}Tx" "$(jq -r .transactionHash <<<"$j")"
  fi
  printf '%s' "$addr"
}

# 1-2. tokens + oracles
USDC_BASE="$(step .baseSepolia.usdc "$BASE_RPC" src/MockUSDC.sol:MockUSDC)"
ORACLE_BASE="$(step .baseSepolia.oracle "$BASE_RPC" src/OutcomeOracle.sol:OutcomeOracle --constructor-args "$DEPLOYER")"
USDC_UNI="$(step .unichainSepolia.usdc "$UNI_RPC" src/MockUSDC.sol:MockUSDC)"
ORACLE_UNI="$(step .unichainSepolia.oracle "$UNI_RPC" src/OutcomeOracle.sol:OutcomeOracle --constructor-args "$DEPLOYER")"
log "Base     usdc $USDC_BASE  oracle $ORACLE_BASE"
log "Unichain usdc $USDC_UNI  oracle $ORACLE_UNI"

# 3. reactive contract
RC="$(BROADCAST_FLAG="${LASNA_BROADCAST_FLAG---broadcast}" step .lasna.reactive "$LASNA" \
  src/LastCallReactive.sol:LastCallReactive --value "$RC_VALUE" \
  --constructor-args 84532 "$ORACLE_BASE" 1301 "$ORACLE_UNI")"
log "Lasna    reactive $RC"

# 4-5. markets
MARKET_BASE="$(step .baseSepolia.market "$BASE_RPC" src/LastCallMarket.sol:LastCallMarket --value "$MARKET_VALUE" \
  --constructor-args "$BASE_PROXY" "$RC" "$ORACLE_BASE" "$USDC_BASE")"
MARKET_UNI="$(step .unichainSepolia.market "$UNI_RPC" src/LastCallMarket.sol:LastCallMarket --value "$MARKET_VALUE" \
  --constructor-args "$UNI_PROXY" "$RC" "$ORACLE_UNI" "$USDC_UNI")"
log "Base     market $MARKET_BASE"
log "Unichain market $MARKET_UNI"

# 6. wiring (checks on-chain state, so reruns are no-ops)
ZERO=0x0000000000000000000000000000000000000000
lower() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
wire_oracle() { # rpc oracle market
  local cur
  cur="$(cast call "$2" 'market()(address)' --rpc-url "$1")"
  if [[ "$cur" == "$ZERO" ]]; then
    local h
    h="$(send "$1" "$2" 'setMarket(address)' "$3")" || exit 1
    log "oracle $2 setMarket: $h"
  elif [[ "$(lower "$cur")" != "$(lower "$3")" ]]; then
    echo "oracle $2 already wired to $cur (expected $3); setMarket is one-shot" >&2
    exit 1
  fi
}
wire_rc() { # chainId market
  local cur
  cur="$(cast call "$RC" 'marketOf(uint256)(address)' "$1" --rpc-url "$LASNA")"
  if [[ "$(lower "$cur")" != "$(lower "$2")" ]]; then
    local h
    h="$(send "$LASNA" "$RC" 'setMarket(uint256,address)' "$1" "$2")" || exit 1
    log "rc.setMarket($1): $h"
  fi
}
wire_oracle "$BASE_RPC" "$ORACLE_BASE" "$MARKET_BASE"
wire_oracle "$UNI_RPC" "$ORACLE_UNI" "$MARKET_UNI"
wire_rc 84532 "$MARKET_BASE"
wire_rc 1301 "$MARKET_UNI"

json_set "$OUT" .deployedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
json_set "$OUT" .commit "$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
log "wired. deployments → $OUT"

# 7. health
DEPLOYMENTS="$OUT" npx tsx scripts/health.ts
