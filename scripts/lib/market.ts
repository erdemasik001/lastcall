import { parseEventLogs, type Hex, type TransactionReceipt } from 'viem';
import { loadAbi } from './contracts.js';
import { CHAIN_ID, OUTCOME_NO, OUTCOME_YES, side, type Deployments } from './deployments.js';
import { write } from './tx.js';
import { account, type Role } from './wallets.js';

/** mUSDC has 6 decimals. */
export const U = 10n ** 6n;

const marketAbi = () => loadAbi('LastCallMarket');

/** Lists the same market id on Base (home) and Unichain (mirror). Different chains → parallel. */
export async function createBoth(d: Deployments, id: Hex, delta: number, voidEnabled: boolean) {
  const abi = marketAbi();
  await Promise.all(
    (['base', 'uni'] as const).map((k) =>
      write(k, 'deployer', {
        address: side(d, k).market,
        abi,
        functionName: 'createMarket',
        args: [id, BigInt(CHAIN_ID.base), BigInt(delta), voidEnabled],
      }),
    ),
  );
}

/** A bet on the Unichain mirror. */
export function betMirror(d: Deployments, id: Hex, role: Role, outcome: number, amount: bigint) {
  return write('uni', role, { address: side(d, 'uni').market, abi: marketAbi(), functionName: 'bet', args: [id, outcome, amount] });
}

/** Alice YES 3,000 and Bob NO 2,000 on the mirror (different accounts → parallel). */
export async function honestBets(d: Deployments, id: Hex) {
  await Promise.all([betMirror(d, id, 'alice', OUTCOME_YES, 3_000n * U), betMirror(d, id, 'bob', OUTCOME_NO, 2_000n * U)]);
}

export interface SettleResult {
  receipt: TransactionReceipt;
  voidedCount: number;
  voidedAmount: bigint;
  /** Bettor addresses (lowercase) of voided bets, from `BetVoided` events. */
  voidedBettors: string[];
}

/** Settles the mirror; results come from the receipt's events (no follow-up reads against a lagging node). */
export async function settleMirror(d: Deployments, id: Hex): Promise<SettleResult> {
  const abi = marketAbi();
  const receipt = await write('uni', 'deployer', { address: side(d, 'uni').market, abi, functionName: 'settle', args: [id, 100n] });
  const settled = parseEventLogs({ abi, logs: receipt.logs, eventName: 'Settled' })[0] as unknown as {
    args: { voidedCount: number; voidedAmount: bigint };
  };
  const voided = parseEventLogs({ abi, logs: receipt.logs, eventName: 'BetVoided' }) as unknown as { args: { bettor: string } }[];
  return {
    receipt,
    voidedCount: Number(settled.args.voidedCount),
    voidedAmount: settled.args.voidedAmount,
    voidedBettors: voided.map((v) => v.args.bettor.toLowerCase()),
  };
}

export interface ClaimResult {
  payout: bigint;
  refund: bigint;
  tx: Hex;
}

/** Claims on the mirror for one role; payout and refund come from the `Claimed` event. */
export async function claimMirror(d: Deployments, id: Hex, role: Role): Promise<ClaimResult> {
  const abi = marketAbi();
  const r = await write('uni', role, { address: side(d, 'uni').market, abi, functionName: 'claim', args: [id] });
  const ev = parseEventLogs({ abi, logs: r.logs, eventName: 'Claimed' })[0] as unknown as { args: { payout: bigint; refund: bigint } };
  return { payout: ev.args.payout, refund: ev.args.refund, tx: r.transactionHash };
}

export const addressOf = (role: Role) => account(role).address.toLowerCase();

/** Percentile with linear interpolation (p in [0, 100]); NaN for an empty list. */
export function percentile(values: number[], p: number): number {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const idx = (p / 100) * (v.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return v[lo] + (v[hi] - v[lo]) * (idx - lo);
}
