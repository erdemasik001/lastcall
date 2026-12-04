import type { Hex } from 'viem';
import { CHAINS, publicClient, txUrl, type ChainKey } from './chains.js';
import { env } from './config.js';
import { eventOf, loadAbi } from './contracts.js';
import { CHAIN_ID, KIND_NAME, KIND_SUSPEND, side, type Deployments } from './deployments.js';
import { c, short } from './log.js';
import { getBlockTimes, waitForLog, type LogHit } from './watch.js';

export interface LoopPoint {
  chain: ChainKey;
  block: bigint;
  ts: bigint;
  tsMs?: bigint;
  wallMs: number;
  txHash: Hex;
}

/** One full loop: origin `Reported` (t0) → Lasna `Relayed` (t1) → destination `Suspended`/`Resolved` remote (t2). */
export interface LoopResult {
  kind: number;
  marketId: Hex;
  sentWallMs: number;
  origin: LoopPoint;
  lasna?: LoopPoint;
  dest?: LoopPoint;
  /** ts2 − ts0 (s, block-timestamp resolution). */
  windowChainS?: number;
  /** w2 − w0 (ms, ±POLL_MS). */
  windowWallMs?: number;
  /** ts1 − ts0 (s). */
  leg1?: number;
  /** ts2 − ts1 (s). */
  leg2?: number;
  /** b2 − (first destination block with ts ≥ ts0). */
  exposedBlocks?: number;
}

const point = (chain: ChainKey, h: LogHit): LoopPoint => ({
  chain,
  block: h.blockNumber,
  ts: h.blockTimestamp,
  tsMs: h.blockTimestampMs,
  wallMs: h.wallMs,
  txHash: h.txHash,
});

/** Walks back from `hi` to find the first block whose timestamp is ≥ ts0. */
async function firstBlockAtOrAfter(key: ChainKey, ts0: bigint, hi: bigint): Promise<bigint> {
  const pc = publicClient(key);
  let b = hi;
  for (let i = 0; i < 300 && b > 0n; i++) {
    const prev = await getBlockTimes(pc, b - 1n);
    if (prev.timestamp < ts0) return b;
    b--;
  }
  return b;
}

export interface MeasureOpts {
  d: Deployments;
  marketId: Hex;
  kind: number;
  originKey: 'base' | 'uni';
  destKey: 'base' | 'uni';
  /** Sends the origin oracle tx; called after all watchers are armed. */
  send: () => Promise<Hex>;
  timeoutMs?: number;
  pollMs?: number;
}

/** Arms watchers on all three chains, sends the origin tx, and measures the loop (plan Section 9.2). */
export async function measureLoop(o: MeasureOpts): Promise<LoopResult> {
  const oracleAbi = loadAbi('OutcomeOracle');
  const rcAbi = loadAbi('LastCallReactive');
  const marketAbi = loadAbi('LastCallMarket');
  const origin = side(o.d, o.originKey);
  const dest = side(o.d, o.destKey);
  const destChainId = BigInt(CHAIN_ID[o.destKey]);
  const pollMs = o.pollMs ?? env.POLL_MS;
  const timeoutMs = o.timeoutMs ?? 90_000;

  const [fo, fl, fd] = await Promise.all([
    publicClient(o.originKey).getBlockNumber(),
    publicClient('lasna').getBlockNumber(),
    publicClient(o.destKey).getBlockNumber(),
  ]);
  const common = { pollMs, timeoutMs };
  const pO = waitForLog({
    ...common,
    client: publicClient(o.originKey),
    address: origin.oracle,
    event: eventOf(oracleAbi, 'Reported'),
    args: { marketId: o.marketId, kind: o.kind },
    fromBlock: fo,
  });
  const pL = waitForLog({
    ...common,
    client: publicClient('lasna'),
    address: o.d.lasna.reactive,
    event: eventOf(rcAbi, 'Relayed'),
    args: { marketId: o.marketId, kind: o.kind },
    match: (a) => a.targetChainId === destChainId,
    fromBlock: fl,
  });
  const pD = waitForLog({
    ...common,
    client: publicClient(o.destKey),
    address: dest.market,
    event: eventOf(marketAbi, o.kind === KIND_SUSPEND ? 'Suspended' : 'Resolved'),
    args: { id: o.marketId },
    match: (a) => a.remote === true,
    fromBlock: fd,
  });

  const sentWallMs = Date.now();
  await o.send();
  const [sO, sL, sD] = await Promise.allSettled([pO, pL, pD]);
  if (sO.status !== 'fulfilled') throw new Error(`origin Reported not observed: ${(sO.reason as Error).message}`);

  const r: LoopResult = { kind: o.kind, marketId: o.marketId, sentWallMs, origin: point(o.originKey, sO.value) };
  if (sL.status === 'fulfilled') r.lasna = point('lasna', sL.value);
  if (sD.status === 'fulfilled') r.dest = point(o.destKey, sD.value);

  if (r.lasna) r.leg1 = Number(r.lasna.ts - r.origin.ts);
  if (r.dest) {
    r.windowChainS = Number(r.dest.ts - r.origin.ts);
    r.windowWallMs = r.dest.wallMs - r.origin.wallMs;
    if (r.lasna) r.leg2 = Number(r.dest.ts - r.lasna.ts);
    const first = await firstBlockAtOrAfter(o.destKey, r.origin.ts, r.dest.block);
    r.exposedBlocks = Number(r.dest.block - first);
  }
  return r;
}

/** Prints a loop as a timestamped timeline with explorer links (plan Section 9.6). */
export function printLoop(r: LoopResult, destEvent?: string) {
  const kind = KIND_NAME[r.kind] ?? String(r.kind);
  const t0 = r.origin.wallMs;
  const rel = (w: number) => c.dim(`[+${((w - t0) / 1000).toFixed(3)}s]`);
  const label = (k: ChainKey) => {
    const s = CHAINS[k].label.padEnd(6);
    return k === 'lasna' ? c.magenta(s) : k === 'base' ? c.cyan(s) : c.green(s);
  };
  const ev = destEvent ?? (r.kind === KIND_SUSPEND ? 'Suspended' : 'Resolved');
  console.log(`${rel(r.origin.wallMs)} ${label(r.origin.chain)} Reported ${kind.padEnd(9)} ${short(r.origin.txHash)}  ${txUrl(r.origin.chain, r.origin.txHash)}`);
  if (r.lasna)
    console.log(`${rel(r.lasna.wallMs)} ${label('lasna')} Relayed            ${short(r.lasna.txHash)}  ${txUrl('lasna', r.lasna.txHash)}`);
  else console.log(`           ${label('lasna')} ${c.yellow('Relayed not observed')}`);
  if (r.dest)
    console.log(`${rel(r.dest.wallMs)} ${label(r.dest.chain)} ${(ev + ' (remote)').padEnd(19)}${short(r.dest.txHash)}  ${txUrl(r.dest.chain, r.dest.txHash)}`);
  else console.log(`           ${c.red('destination callback not observed')}`);
  if (r.dest)
    console.log(
      c.bold(`  stale window: ${r.windowChainS}s chain-side · ${r.windowWallMs}ms wall-clock · leg1 ${r.leg1 ?? '?'}s · leg2 ${r.leg2 ?? '?'}s · exposed ${r.exposedBlocks} blocks`),
    );
}

/** JSON.stringify with bigint support. */
export function toJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);
}
