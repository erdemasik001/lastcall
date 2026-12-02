/**
 * Phase 0 — full-loop probe.
 *   Base ProbeOrigin.ping(id) → Lasna ProbeReactive.react() → ProbeCallback.pong on Unichain AND Base (2 callbacks / react)
 *
 * Answers: does a full loop work? Do two callbacks from one react() both arrive? First latency numbers.
 *
 * Usage: npx tsx scripts/probe-loop.ts [--pings 5] [--timeout-s 90] [--gap-s 3]
 * Needs: MNEMONIC in .env, deployments/probe.json (script/deploy-probe.sh), `forge build`.
 * Output: console timeline + results/probe-loop.csv
 */
import type { Address, Hex } from 'viem';
import { publicClient, SYSTEM_CONTRACT, txUrl, CHAINS } from './lib/chains.js';
import { env, readJson, sleep, writeText } from './lib/config.js';
import { eventOf, loadAbi } from './lib/contracts.js';
import { c, log, pct, short } from './lib/log.js';
import { account, walletClient } from './lib/wallets.js';
import { waitForLog, type LogHit } from './lib/watch.js';

const argv = process.argv.slice(2);
const arg = (name: string, d: number) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? Number(argv[i + 1]) : d;
};
const PINGS = arg('pings', 5);
const TIMEOUT_MS = arg('timeout-s', 90) * 1000;
const GAP_MS = arg('gap-s', 3) * 1000;

interface ProbeDeployment {
  baseSepolia: { origin: Address; callback: Address };
  unichainSepolia: { callback: Address };
  lasna: { reactive: Address };
}

const debtAbi = [
  {
    type: 'function',
    name: 'debt',
    stateMutability: 'view',
    inputs: [{ name: 'contract_', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;

async function preflight(d: ProbeDeployment) {
  const me = account('deployer').address;
  const [bal, rcBal, rcDebt, uniDebt, baseDebt, cbUniBal, cbBaseBal] = await Promise.all([
    publicClient('base').getBalance({ address: me }),
    publicClient('lasna').getBalance({ address: d.lasna.reactive }),
    publicClient('lasna').readContract({ address: SYSTEM_CONTRACT, abi: debtAbi, functionName: 'debt', args: [d.lasna.reactive] }),
    publicClient('uni').readContract({ address: CHAINS.uni.callbackProxy!, abi: debtAbi, functionName: 'debt', args: [d.unichainSepolia.callback] }),
    publicClient('base').readContract({ address: CHAINS.base.callbackProxy!, abi: debtAbi, functionName: 'debt', args: [d.baseSepolia.callback] }),
    publicClient('uni').getBalance({ address: d.unichainSepolia.callback }),
    publicClient('base').getBalance({ address: d.baseSepolia.callback }),
  ]);
  log.info(`deployer ${short(me)} Base balance ${Number(bal) / 1e18} ETH`);
  log.info(`RC balance ${Number(rcBal) / 1e18} lREACT, debt ${rcDebt}`);
  log.info(`cbUni balance ${Number(cbUniBal) / 1e18} ETH, proxy debt ${uniDebt}`);
  log.info(`cbBase balance ${Number(cbBaseBal) / 1e18} ETH, proxy debt ${baseDebt}`);
  if (rcDebt > 0n || uniDebt > 0n || baseDebt > 0n) log.warn('non-zero debt: callbacks/react may be blocked (InDebt) — run coverDebt()');
}

type Settled = PromiseSettledResult<LogHit>;
const hit = (s: Settled) => (s.status === 'fulfilled' ? s.value : undefined);

async function main() {
  const d = readJson<ProbeDeployment>(process.env.PROBE_OUT || 'deployments/probe.json');
  const originAbi = loadAbi('ProbeOrigin');
  const rcAbi = loadAbi('ProbeReactive');
  const cbAbi = loadAbi('ProbeCallback');
  const PING = eventOf(originAbi, 'Ping');
  const SEEN = eventOf(rcAbi, 'PingSeen');
  const PONG = eventOf(cbAbi, 'Pong');

  const base = publicClient('base');
  const uni = publicClient('uni');
  const lasna = publicClient('lasna');
  const wallet = walletClient('base', 'deployer');

  console.log(c.bold(`Probe loop — ${PINGS} pings, POLL_MS=${env.POLL_MS}, timeout ${TIMEOUT_MS / 1000}s\n`));
  await preflight(d);

  const header = [
    'ping', 'id', 'h0', 'b0', 'ts0', 'ts0_ms', 'w0',
    'h1', 'b1', 'ts1', 'w1',
    'h_uni', 'b_uni', 'ts_uni', 'w_uni',
    'h_base', 'b_base', 'ts_base_ms', 'w_base',
    'uni_window_wall_ms', 'uni_window_chain_s', 'base_window_wall_ms', 'base_window_chain_ms', 'leg1_s', 'leg2_uni_s',
  ];
  const rows: (string | number | bigint)[][] = [];
  const uniWall: number[] = [];
  const baseWall: number[] = [];
  let uniOk = 0;
  let baseOk = 0;
  let seenOk = 0;
  let both = 0;

  for (let i = 1; i <= PINGS; i++) {
    const id = BigInt(Date.now()) * 1000n + BigInt(i);
    const [fb, fu, fl] = await Promise.all([base.getBlockNumber(), uni.getBlockNumber(), lasna.getBlockNumber()]);
    const common = { pollMs: env.POLL_MS, timeoutMs: TIMEOUT_MS, args: { id } };

    // Watchers first, then the origin tx (Section 9.1).
    const pPing = waitForLog({ ...common, client: base, address: d.baseSepolia.origin, event: PING, fromBlock: fb });
    const pSeen = waitForLog({ ...common, client: lasna, address: d.lasna.reactive, event: SEEN, fromBlock: fl });
    const pUni = waitForLog({ ...common, client: uni, address: d.unichainSepolia.callback, event: PONG, fromBlock: fu });
    const pBase = waitForLog({ ...common, client: base, address: d.baseSepolia.callback, event: PONG, fromBlock: fb });

    log.info(c.bold(`ping #${i}`), `id=${id}`);
    let txHash: Hex;
    try {
      txHash = await wallet.writeContract({
        address: d.baseSepolia.origin,
        abi: originAbi,
        functionName: 'ping',
        args: [id],
        chain: CHAINS.base.chain,
        account: account('deployer'),
      });
    } catch (e) {
      log.err('ping tx failed:', (e as Error).message.split('\n')[0]);
      break;
    }
    const [sPing, sSeen, sUni, sBase] = await Promise.allSettled([pPing, pSeen, pUni, pBase]);
    const p0 = hit(sPing);
    const p1 = hit(sSeen);
    const pu = hit(sUni);
    const pb = hit(sBase);

    if (!p0) {
      log.err(`origin Ping not observed (tx ${txHash})`);
      rows.push([i, id, txHash]);
      continue;
    }
    const t0 = p0.wallMs;
    const rel = (w: number) => `+${((w - t0) / 1000).toFixed(3)}s`;
    log.info(`  ${rel(t0)}  ${c.cyan('Base ')}  Ping         ${short(p0.txHash)}  ${txUrl('base', p0.txHash)}`);
    if (p1) {
      seenOk++;
      log.info(`  ${rel(p1.wallMs)}  ${c.magenta('Lasna')}  PingSeen     ${short(p1.txHash)}  ${txUrl('lasna', p1.txHash)}  (ts Δ ${Number(p1.blockTimestamp - p0.blockTimestamp)}s)`);
    } else log.warn(`  Lasna PingSeen NOT observed via eth_getLogs (${(sSeen as PromiseRejectedResult).reason?.message ?? ''})`);
    if (pu) {
      uniOk++;
      uniWall.push(pu.wallMs - t0);
      log.info(`  ${rel(pu.wallMs)}  ${c.green('Uni  ')}  Pong         ${short(pu.txHash)}  ${txUrl('uni', pu.txHash)}  (ts Δ ${Number(pu.blockTimestamp - p0.blockTimestamp)}s)`);
    } else log.warn(`  Unichain Pong NOT observed`);
    if (pb) {
      baseOk++;
      baseWall.push(pb.wallMs - t0);
      const msΔ = pb.blockTimestampMs !== undefined && p0.blockTimestampMs !== undefined ? `${Number(pb.blockTimestampMs - p0.blockTimestampMs)}ms` : '?';
      log.info(`  ${rel(pb.wallMs)}  ${c.cyan('Base ')}  Pong         ${short(pb.txHash)}  ${txUrl('base', pb.txHash)}  (ts Δ ${msΔ})`);
    } else log.warn(`  Base Pong NOT observed`);
    if (pu && pb) both++;

    rows.push([
      i, id, p0.txHash, p0.blockNumber, p0.blockTimestamp, p0.blockTimestampMs ?? '', p0.wallMs,
      p1?.txHash ?? '', p1?.blockNumber ?? '', p1?.blockTimestamp ?? '', p1?.wallMs ?? '',
      pu?.txHash ?? '', pu?.blockNumber ?? '', pu?.blockTimestamp ?? '', pu?.wallMs ?? '',
      pb?.txHash ?? '', pb?.blockNumber ?? '', pb?.blockTimestampMs ?? '', pb?.wallMs ?? '',
      pu ? pu.wallMs - t0 : '',
      pu ? Number(pu.blockTimestamp - p0.blockTimestamp) : '',
      pb ? pb.wallMs - t0 : '',
      pb && pb.blockTimestampMs !== undefined && p0.blockTimestampMs !== undefined ? Number(pb.blockTimestampMs - p0.blockTimestampMs) : '',
      p1 ? Number(p1.blockTimestamp - p0.blockTimestamp) : '',
      p1 && pu ? Number(pu.blockTimestamp - p1.blockTimestamp) : '',
    ]);
    if (i < PINGS) await sleep(GAP_MS);
  }

  const csv = [header.join(','), ...rows.map((r) => r.map(String).join(','))].join('\n') + '\n';
  const p = writeText('results/probe-loop.csv', csv);

  const fmt = (xs: number[]) => (xs.length ? `p50 ${pct(xs, 50)}ms / max ${Math.max(...xs)}ms (n=${xs.length})` : 'n/a');
  console.log(c.bold('\nSummary'));
  console.log(`  Lasna PingSeen visible via eth_getLogs: ${seenOk}/${rows.length}`);
  console.log(`  Unichain Pong:  ${uniOk}/${rows.length}   window_wall_ms ${fmt(uniWall)}`);
  console.log(`  Base Pong:      ${baseOk}/${rows.length}   window_wall_ms ${fmt(baseWall)}`);
  console.log(`  Two callbacks from one react(): ${both > 0 ? c.green('YES') : c.red('NO / not observed')} (${both}/${rows.length} pings got both)`);
  console.log(`  wrote ${p}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
