/**
 * Data the live monitor needs besides the chains themselves, shared by the dev server (scripts/ui.ts) and the
 * static build (scripts/ui-build.ts): addresses, role labels, results summary and a recorded round to show when
 * no market is live.
 */
import type { Hex } from 'viem';
import { publicClient } from './chains.js';
import { readCsv } from './csv.js';
import { loadDeployments } from './deployments.js';
import { percentile } from './market.js';
import { account, ROLES, type Role } from './wallets.js';

export type UiChain = 'base' | 'uni' | 'lasna';

export interface Featured {
  id: Hex;
  mode: string;
  /** Harness wall-clock stale window for this round (Base report seen → Unichain close seen). */
  windowMs: number;
  /** Block ranges (inclusive, decimal strings) to backfill on page load. */
  ranges: Record<UiChain, [string, string]>;
}

export function uiRoles(): Record<string, string> {
  const roles: Record<string, string> = {};
  for (const r of Object.keys(ROLES) as Role[]) if (r !== 'deployer') roles[account(r).address.toLowerCase()] = r;
  return roles;
}

export function uiResults() {
  const lat = readCsv('results/latency.csv').filter((r) => r.window_wall_ms !== '');
  const num = (rows: Record<string, string>[], k: string) => rows.map((r) => Number(r[k])).filter(Number.isFinite);
  const stat = (rows: Record<string, string>[], k: string) => {
    const v = num(rows, k);
    return { p50: percentile(v, 50), p95: percentile(v, 95), max: v.length ? Math.max(...v) : NaN, n: v.length };
  };
  const latency = Object.fromEntries(
    ['SUSPEND', 'RESOLVE'].map((k) => {
      const rows = lat.filter((r) => r.kind === k);
      return [k, { wallMs: stat(rows, 'window_wall_ms'), chainS: stat(rows, 'window_chain_s'), exposed: stat(rows, 'exposed_blocks') }];
    }),
  );
  const all = num(lat, 'window_wall_ms');
  const B = 250;
  const lo = all.length ? Math.floor(Math.min(...all) / B) * B : 0;
  const hi = all.length ? Math.floor(Math.max(...all) / B) * B : 0;
  const histogram: { from: number; count: number }[] = [];
  for (let b = lo; b <= hi; b += B) histogram.push({ from: b, count: all.filter((x) => x >= b && x < b + B).length });
  const ablation = ['M0', 'M1', 'M2'].map((mode) => {
    const rows = readCsv(`results/sniper-${mode}.csv`);
    const n = rows.length || 1;
    const mean = (k: string) => num(rows, k).reduce((a, b) => a + b, 0) / n;
    return {
      mode,
      rounds: rows.length,
      included: rows.filter((r) => r.sniper_included === 'true').length,
      voided: rows.filter((r) => r.sniper_voided === 'true').length,
      sniperPnl: mean('sniper_pnl'),
      alicePnl: mean('alice_pnl'),
      windowP50: percentile(num(rows, 'window_wall_ms'), 50),
    };
  });
  return { loops: all.length, latency, histogram, ablation };
}

/** Finds the Lasna block mined closest to `ts` (seconds) by interpolation; Lasna blocks are not exactly regular. */
async function lasnaBlockAt(ts: number): Promise<bigint> {
  const c = publicClient('lasna');
  let hi = await c.getBlock();
  let lo = await c.getBlock({ blockNumber: hi.number - 20_000n });
  for (let i = 0; i < 6; i++) {
    const span = Number(hi.timestamp - lo.timestamp) || 1;
    const guess = lo.number + BigInt(Math.round((Number(hi.number - lo.number) * (ts - Number(lo.timestamp))) / span));
    const b = await c.getBlock({ blockNumber: guess });
    if (Math.abs(Number(b.timestamp) - ts) <= 2) return b.number;
    if (Number(b.timestamp) < ts) lo = b;
    else hi = b;
  }
  return lo.number;
}

/** The newest LastCall (M2) sniper round in results/: a complete round with a voided snipe, to show when idle. */
export async function featuredRound(): Promise<Featured | null> {
  const rows = readCsv('results/sniper-M2.csv').filter((r) => r.sniper_voided === 'true' && r.close_tx && r.resolve_tx);
  const r = rows[rows.length - 1];
  if (!r) return null;
  const [baseRc, uniRc] = await Promise.all([
    publicClient('base').getTransactionReceipt({ hash: r.resolve_tx as Hex }),
    publicClient('uni').getTransactionReceipt({ hash: r.close_tx as Hex }),
  ]);
  const lasna = await lasnaBlockAt(Number(r.ts0));
  const span = (b: bigint, before: bigint, after: bigint): [string, string] => [String(b - before), String(b + after)];
  return {
    id: r.market_id as Hex,
    mode: r.mode,
    windowMs: Number(r.window_wall_ms),
    ranges: {
      base: span(baseRc.blockNumber, 30n, 30n), // 200 ms blocks: ±6 s around the oracle report
      uni: span(uniRc.blockNumber, 45n, 45n), // 1 s blocks: market creation, bets, close, settle and claims
      lasna: span(lasna, 60n, 60n),
    },
  };
}

/**
 * `limits` overrides the UI's eth_getLogs blocks per request (`chunk`; the defaults suit Alchemy's free tier) and
 * its poll intervals in ms (`pollMs`).
 */
export async function uiConfig(
  rpc: Record<UiChain, string>,
  limits: { chunk?: Record<UiChain, number>; pollMs?: Record<UiChain, number> } = {},
) {
  return { deployments: loadDeployments(), roles: uiRoles(), rpc, ...limits, featured: await featuredRound().catch(() => null) };
}
