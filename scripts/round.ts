/**
 * One full LastCall round with a readable timeline (plan Section 9.6; used for the video).
 *
 *   1. createMarket on Base (home) and Unichain (mirror)
 *   2. Alice YES 3,000 and Bob NO 2,000 on the mirror, then wait delta+2 s (honest bets stay valid)
 *   3. [--late-bet] Sniper YES 5,000 on the mirror right before the first report (lands inside `delta`)
 *   4. oracle.suspend on Base → measure loop          (skip with --no-suspend)
 *   5. wait 2s, oracle.resolve(YES) on Base → measure loop
 *   6. settle both markets, everyone claims, print P&L
 *
 * Usage: npx tsx scripts/round.ts [--delta 5] [--late-bet] [--no-void] [--no-suspend]
 * Output: console timeline + results/round-<unix>.json (+ results/round-latest.json)
 */
import { keccak256, parseEventLogs, toHex, type Hex } from 'viem';
import { publicClient, txUrl } from './lib/chains.js';
import { env, sleep, writeText } from './lib/config.js';
import { loadAbi } from './lib/contracts.js';
import { CHAIN_ID, KIND_RESOLVE, KIND_SUSPEND, OUTCOME_NO, OUTCOME_YES, loadDeployments, side } from './lib/deployments.js';
import { c, log, short } from './lib/log.js';
import { measureLoop, printLoop, toJson, type LoopResult } from './lib/loop.js';
import { getBlockTimes } from './lib/watch.js';
import { sendWrite, waitReceipt, write } from './lib/tx.js';
import { account, type Role } from './lib/wallets.js';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string, d: number) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? Number(argv[i + 1]) : d;
};
const DELTA = opt('delta', env.DELTA_S);
const VOID = !flag('no-void');
const LATE_BET = flag('late-bet');
const WITH_SUSPEND = !flag('no-suspend');
const U = 10n ** 6n;

async function main() {
  const d = loadDeployments();
  const marketAbi = loadAbi('LastCallMarket');
  const oracleAbi = loadAbi('OutcomeOracle');
  const home = side(d, 'base');
  const mirror = side(d, 'uni');
  const id = keccak256(toHex(`lastcall-round-${Date.now()}`)) as Hex;

  console.log(c.bold(`LastCall round — home Base → mirror Unichain · delta ${DELTA}s · void ${VOID ? 'ON' : 'OFF'} · late bet ${LATE_BET ? 'YES' : 'no'}`));
  console.log(c.dim(`market id ${id}\n`));

  // 1. list the market on both chains (different chains → parallel)
  await Promise.all(
    (['base', 'uni'] as const).map((k) =>
      write(k, 'deployer', {
        address: side(d, k).market,
        abi: marketAbi,
        functionName: 'createMarket',
        args: [id, BigInt(CHAIN_ID.base), BigInt(DELTA), VOID],
      }),
    ),
  );
  log.ok('market created on Base (home) and Unichain (mirror)');

  // 2. honest bets on the mirror (different accounts → parallel)
  const bet = (role: Role, sideOut: number, amount: bigint) =>
    write('uni', role, { address: mirror.market, abi: marketAbi, functionName: 'bet', args: [id, sideOut, amount] });
  await Promise.all([bet('alice', OUTCOME_YES, 3_000n * U), bet('bob', OUTCOME_NO, 2_000n * U)]);
  log.ok('Alice YES 3,000 · Bob NO 2,000 on the Unichain mirror');
  // Honest bets must sit more than `delta` before the whistle, otherwise they are (correctly) voided too.
  const leadS = DELTA + 2;
  log.info(c.dim(`waiting ${leadS}s so honest bets are older than delta…`));
  await sleep(leadS * 1000);

  // 3. late bet right before the first report
  let lateBet: { hash: Hex; ts: bigint } | undefined;
  if (LATE_BET) {
    const r = await bet('sniper', OUTCOME_YES, 5_000n * U);
    const blk = await getBlockTimes(publicClient('uni'), r.blockNumber);
    lateBet = { hash: r.transactionHash, ts: blk.timestamp };
    log.warn(`Sniper YES 5,000 on the mirror at ts ${blk.timestamp} (just before the whistle)  ${txUrl('uni', r.transactionHash)}`);
  }

  const report = (fn: 'suspend' | 'resolve') => async () => {
    const hash = await sendWrite('base', 'deployer', {
      address: home.oracle,
      abi: oracleAbi,
      functionName: fn,
      args: fn === 'suspend' ? [id] : [id, OUTCOME_YES],
    });
    void waitReceipt('base', hash, fn).catch((e) => log.err(e.message));
    return hash;
  };

  const loops: LoopResult[] = [];
  if (WITH_SUSPEND) {
    console.log(c.bold('\n— SUSPEND (final whistle) —'));
    const r = await measureLoop({ d, marketId: id, kind: KIND_SUSPEND, originKey: 'base', destKey: 'uni', send: report('suspend') });
    printLoop(r);
    loops.push(r);
    await sleep(2_000);
  }
  console.log(c.bold('\n— RESOLVE YES —'));
  const rr = await measureLoop({ d, marketId: id, kind: KIND_RESOLVE, originKey: 'base', destKey: 'uni', send: report('resolve') });
  printLoop(rr);
  loops.push(rr);
  if (!rr.dest) throw new Error('mirror was not resolved by the callback; cannot settle');

  // 6. settle + claims
  console.log(c.bold('\n— SETTLE & CLAIM (Unichain mirror) —'));
  await write('base', 'deployer', { address: home.market, abi: marketAbi, functionName: 'settle', args: [id, 100n] });
  const st = await write('uni', 'deployer', { address: mirror.market, abi: marketAbi, functionName: 'settle', args: [id, 100n] });
  // From the Settled event in the receipt: no follow-up reads against a possibly lagging RPC node.
  const settledEv = parseEventLogs({ abi: marketAbi, logs: st.logs, eventName: 'Settled' })[0] as unknown as {
    args: { voidedCount: number; voidedAmount: bigint };
  };
  const m = {
    suspendAt: loops.find((l) => l.kind === KIND_SUSPEND)?.origin.ts ?? 0n,
    resolveAt: rr.origin.ts,
    voidedCount: settledEv.args.voidedCount,
    voidedAmount: settledEv.args.voidedAmount,
  };
  log.ok(`settled: ${m.voidedCount} bet(s) voided (${m.voidedAmount / U} mUSDC)  ${txUrl('uni', st.transactionHash)}`);

  const players: { role: Role; stake: bigint }[] = [
    { role: 'alice', stake: 3_000n * U },
    { role: 'bob', stake: 2_000n * U },
  ];
  if (LATE_BET) players.push({ role: 'sniper', stake: 5_000n * U });
  const claims: Record<string, { stake: string; payout: string; refund: string; pnl: string; tx: Hex }> = {};
  for (const p of players) {
    const r = await write('uni', p.role, { address: mirror.market, abi: marketAbi, functionName: 'claim', args: [id] });
    // Payout comes from the Claimed event in the receipt (authoritative, no stale reads).
    const ev = parseEventLogs({ abi: marketAbi, logs: r.logs, eventName: 'Claimed' })[0] as unknown as {
      args: { payout: bigint; refund: bigint };
    };
    const payout = ev.args.payout;
    const pnl = payout - p.stake;
    claims[p.role] = {
      stake: String(p.stake / U),
      payout: String(payout / U),
      refund: String(ev.args.refund / U),
      pnl: String(pnl / U),
      tx: r.transactionHash,
    };
    const pnlStr = pnl > 0n ? c.green(`+${pnl / U}`) : pnl < 0n ? c.red(String(pnl / U)) : c.dim('0');
    const refundStr = ev.args.refund > 0n ? c.yellow(` (refund ${ev.args.refund / U})`) : '';
    console.log(
      `  ${p.role.padEnd(7)} stake ${String(p.stake / U).padStart(5)}  payout ${String(payout / U).padStart(6)}${refundStr}  P&L ${pnlStr}   ${short(r.transactionHash)}`,
    );
  }

  const out = {
    marketId: id,
    delta: DELTA,
    voidEnabled: VOID,
    lateBet,
    cutoff: { suspendAt: m.suspendAt, resolveAt: m.resolveAt },
    voided: { count: m.voidedCount, amount: m.voidedAmount },
    loops,
    claims,
    at: new Date().toISOString(),
  };
  const stamp = Math.floor(Date.now() / 1000);
  writeText(`results/round-${stamp}.json`, toJson(out));
  writeText('results/round-latest.json', toJson(out));
  console.log(c.dim(`\nwrote results/round-${stamp}.json`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
