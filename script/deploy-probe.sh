#!/usr/bin/env bash
# Phase 0 probe deploy (idempotent: steps with an address in deployments/probe.json are skipped).
#   1. Base:     ProbeOrigin
#   2. Lasna:    ProbeReactive(84532, origin)            --value $PROBE_RC_VALUE   (lREACT)
#   3. Base:     ProbeCallback(baseProxy, rc)            --value $PROBE_CB_VALUE   (ETH)
#   4. Unichain: ProbeCallback(uniProxy, rc)             --value $PROBE_CB_VALUE   (ETH)
#   5. Lasna:    rc.addTarget(1301, cbUni); rc.addTarget(84532, cbBase)   → 2 callbacks per react
# Lasna deploys use `forge create --broadcast` (never `forge script`). If --broadcast errors on Lasna,
# rerun with LASNA_BROADCAST_FLAG="" .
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
SYSTEM=0x8888888888888888888888888888888888888888
PROBE_RC_VALUE="${PROBE_RC_VALUE:-2ether}"
PROBE_CB_VALUE="${PROBE_CB_VALUE:-0.005ether}"

OUT="${PROBE_OUT:-deployments/probe.json}"
mkdir -p deployments
[[ -f "$OUT" ]] || echo '{"baseSepolia":{"chainId":84532},"unichainSepolia":{"chainId":1301},"lasna":{"chainId":5318007}}' > "$OUT"

DEPLOYER="$(cast wallet address --mnemonic "$MNEMONIC" --mnemonic-index 0)"
log "deployer $DEPLOYER"
log "balances: base $(cast balance "$DEPLOYER" --rpc-url "$BASE_RPC" --ether) ETH | uni $(cast balance "$DEPLOYER" --rpc-url "$UNI_RPC" --ether) ETH | lasna $(cast balance "$DEPLOYER" --rpc-url "$LASNA" --ether) lREACT"

forge build >/dev/null 2>&1 || forge build

# 1. ProbeOrigin (Base)
ORIGIN="$(json_get "$OUT" .baseSepolia.origin)"
if [[ -z "$ORIGIN" ]]; then
  log "deploying ProbeOrigin on Base…"
  J="$(deploy "$BASE_RPC" src/probe/ProbeOrigin.sol:ProbeOrigin)"
  ORIGIN="$(jq -r .deployedTo <<<"$J")"
  json_set "$OUT" .baseSepolia.origin "$ORIGIN"
  json_set "$OUT" .baseSepolia.originTx "$(jq -r .transactionHash <<<"$J")"
fi
log "ProbeOrigin   (Base)  $ORIGIN"

# 2. ProbeReactive (Lasna)
RC="$(json_get "$OUT" .lasna.reactive)"
if [[ -z "$RC" ]]; then
  log "deploying ProbeReactive on Lasna (value $PROBE_RC_VALUE)…"
  J="$(BROADCAST_FLAG="${LASNA_BROADCAST_FLAG---broadcast}" deploy "$LASNA" src/probe/ProbeReactive.sol:ProbeReactive \
    --value "$PROBE_RC_VALUE" --constructor-args 84532 "$ORIGIN")"
  RC="$(jq -r .deployedTo <<<"$J")"
  json_set "$OUT" .lasna.reactive "$RC"
  json_set "$OUT" .lasna.reactiveTx "$(jq -r .transactionHash <<<"$J")"
fi
log "ProbeReactive (Lasna) $RC"

# 3. ProbeCallback (Base)
CB_BASE="$(json_get "$OUT" .baseSepolia.callback)"
if [[ -z "$CB_BASE" ]]; then
  log "deploying ProbeCallback on Base…"
  J="$(deploy "$BASE_RPC" src/probe/ProbeCallback.sol:ProbeCallback --value "$PROBE_CB_VALUE" --constructor-args "$BASE_PROXY" "$RC")"
  CB_BASE="$(jq -r .deployedTo <<<"$J")"
  json_set "$OUT" .baseSepolia.callback "$CB_BASE"
  json_set "$OUT" .baseSepolia.callbackTx "$(jq -r .transactionHash <<<"$J")"
fi
log "ProbeCallback (Base)  $CB_BASE"

# 4. ProbeCallback (Unichain)
CB_UNI="$(json_get "$OUT" .unichainSepolia.callback)"
if [[ -z "$CB_UNI" ]]; then
  log "deploying ProbeCallback on Unichain…"
  J="$(deploy "$UNI_RPC" src/probe/ProbeCallback.sol:ProbeCallback --value "$PROBE_CB_VALUE" --constructor-args "$UNI_PROXY" "$RC")"
  CB_UNI="$(jq -r .deployedTo <<<"$J")"
  json_set "$OUT" .unichainSepolia.callback "$CB_UNI"
  json_set "$OUT" .unichainSepolia.callbackTx "$(jq -r .transactionHash <<<"$J")"
fi
log "ProbeCallback (Uni)   $CB_UNI"

# 5. Wire targets (Unichain first, then Base) — only if none configured yet.
TARGETS="$(cast call "$RC" 'targets()((uint256,address)[])' --rpc-url "$LASNA")"
if [[ "$TARGETS" == "[]" ]]; then
  log "rc.addTarget(1301, cbUni): $(send "$LASNA" "$RC" 'addTarget(uint256,address)' 1301 "$CB_UNI")"
  log "rc.addTarget(84532, cbBase): $(send "$LASNA" "$RC" 'addTarget(uint256,address)' 84532 "$CB_BASE")"
  TARGETS="$(cast call "$RC" 'targets()((uint256,address)[])' --rpc-url "$LASNA")"
fi
log "rc targets: $TARGETS"

# Health snapshot
log "RC balance $(cast balance "$RC" --rpc-url "$LASNA" --ether) lREACT, SYSTEM.debt(rc)=$(cast call "$SYSTEM" 'debt(address)(uint256)' "$RC" --rpc-url "$LASNA")"
log "cbBase balance $(cast balance "$CB_BASE" --rpc-url "$BASE_RPC" --ether) ETH, proxy.debt=$(cast call "$BASE_PROXY" 'debt(address)(uint256)' "$CB_BASE" --rpc-url "$BASE_RPC")"
log "cbUni  balance $(cast balance "$CB_UNI" --rpc-url "$UNI_RPC" --ether) ETH, proxy.debt=$(cast call "$UNI_PROXY" 'debt(address)(uint256)' "$CB_UNI" --rpc-url "$UNI_RPC")"
log "done → $OUT   next: npx tsx scripts/probe-loop.ts"
