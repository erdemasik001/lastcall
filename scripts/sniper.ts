/**
 * Sniper ablation (plan Section 9.4). Home = Base, mirror = Unichain. SNIPER_ROUNDS rounds per mode:
 *
 *   M0 baseline     RC paused, voidEnabled = false   mirror closed by a keeper `adminClose` KEEPER_DELAY_S after the report
 *   M1 speed only   RC active, voidEnabled = false   mirror closed by the Reactive callback
 *   M2 LastCall     RC active, voidEnabled = true    callback + void (delta = DELTA_S)
 *
 * Each round:
 *   1. createMarket on both chains; Alice YES 3,000 and Bob NO 2,000 on the mirror; wait delta+2 s (honest bets stay valid)
 *   2. the sniper pre-signs `bet(id, YES, 5,000)` on the mirror (nonce, fees and gas fixed up front)
 *   3. the sniper polls the home chain every 100 ms for the oracle's `Reported(RESOLVE)`
 *   4. oracle.resolve(YES) on Base; the sniper broadcasts the signed tx the moment it sees the event
 *   5. the mirror closes (callback or keeper); settle; everyone claims; P&L from the `Claimed` events
 *
 * Honesty rule: the sniper is not slowed down artificially; it reacts as fast as its polling allows.
 * The RC is always unpaused again on exit, even if a round fails.
 *
 * Usage: npx tsx scripts/sniper.ts [--modes M0,M1,M2] [--rounds 10] [--append] [--no-save]
 * Output: results/sniper-M0.csv, results/sniper-M1.csv, results/sniper-M2.csv
 */
import { encodeFunctionData, keccak256, toHex, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { publicClient, txUrl } from './lib/chains.js';
import { env, requireEnv, sleep } from './lib/config.js';
import { eventOf, loadAbi } from './lib/contracts.js';
import { readCsv, writeCsv, type Row } from './lib/csv.js';
import { KIND_RESOLVE, OUTCOME_YES, loadDeployments, side, type Deployments } from './lib/deployments.js';
import { c, log, short } from './lib/log.js';
import { U, addressOf, claimMirror, createBoth, honestBets, settleMirror, type ClaimResult } from './lib/market.js';
import { getBlockTimes, waitForLog, type LogHit } from './lib/watch.js';
import { sendWrite, waitReceipt, write } from './lib/tx.js';
import { ROLES } from './lib/wallets.js';

type Mode = 'M0' | 'M1' | 'M2';
const MODES: Record<Mode, { rcActive: boolean; voidEnabled: boolean; label: string }> = {
  M0: { rcActive: false, voidEnabled: false, label: 'baseline: keeper closes after KEEPER_DELAY_S, no void' },
  M1: { rcActive: true, voidEnabled: false, label: 'speed only: Reactive callback, no void' },
  M2: { rcActive: true, voidEnabled: true, label: 'LastCall: Reactive callback + void' },
};

const argv = process.argv.slice(2);
const arg = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const ROUNDS = Number(arg('rounds') ?? env.SNIPER_ROUNDS);
const SELECTED = (arg('modes') ?? 'M0,M1,M2').split(',').map((m) => m.trim().toUpperCase()) as Mode[];
const APPEND = argv.includes('--append');
/** For the demo video: run rounds without touching results/sniper-M*.csv. */
const NO_SAVE = argv.includes('--no-save');
const SNIPER_POLL_MS = 100;
const SNIPER_STAKE = 5_000n * U;
const ALICE_STAKE = 3_000n * U;
const BOB_STAKE = 2_000n * U;

export const SNIPER_COLUMNS = [
  'round', 'mode', 'sniper_included', 'sniper_voided', 'sniper_pnl', 'alice_pnl', 'bob_pnl',
  'window_wall_ms', 'window_chain_s', 'sniper_send_after_ms', 'ts0', 'sniper_ts', 'close_ts',
  'resolve_tx', 'sniper_tx', 'close_tx', 'market_id',
] as const;

/** Signs with the sniper key directly (no nonceManager): the tx is prepared before we know if it will be sent. */
const sniperSigner = () => mnemonicToAccount(requireEnv('MNEMONIC'), { addressIndex: ROLES.sniper });

async function signSnipe(d: Deployments, id: Hex) {
  const pc = publicClient('uni');
  const signer = sniperSigner();
  const [nonce, fees] = await Promise.all([
    pc.getTransactionCount({ address: signer.address, blockTag: 'pending' }),
    pc.estimateFeesPerGas(),
  ]);
  const data = encodeFunctionData({ abi: loadAbi('LastCallMarket'), functionName: 'bet', args: [id, OUTCOME_YES, SNIPER_STAKE] });
  return signer.signTransaction({
    chainId: 1301,
    type: 'eip1559',
    to: side(d, 'uni').market,
    data,
    gas: 300_000n,
    nonce,
    maxFeePerGas: fees.maxFeePerGas * 2n,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
}

async function setRcPaused(d: Deployments, paused: boolean) {
  const abi = loadAbi('LastCallReactive');
  const cur = (await publicClient('lasna').readContract({ address: d.lasna.reactive, abi, functionName: 'paused' })) as boolean;
  if (cur === paused) return;
  const r = await write('lasna', 'deployer', { address: d.lasna.reactive, abi, functionName: 'setPaused', args: [paused] });
  log.info(`rc.setPaused(${paused})  ${short(r.transactionHash)}`);
}

async function oneRound(d: Deployments, mode: Mode, round: number): Promise<Row> {
  const cfg = MODES[mode];
  const marketAbi = loadAbi('LastCallMarket');
  const mirror = side(d, 'uni').market;
  const id = keccak256(toHex(`lastcall-sniper-${mode}-${Date.now()}-${round}`)) as Hex;

  await createBoth(d, id, env.DELTA_S, cfg.voidEnabled);
  await honestBets(d, id);
  await sleep((env.DELTA_S + 2) * 1000);

  let signed = await signSnipe(d, id);
  const [fromBase, fromUni] = await Promise.all([publicClient('base').getBlockNumber(), publicClient('uni').getBlockNumber()]);

  // The sniper: watch the home oracle and fire the pre-signed bet in `onFound`, i.e. the moment the result is
  // visible, before the watcher's own follow-up block lookup.
  let sendW = 0;
  let fire: Promise<Hex> | undefined;
  const broadcast = async (): Promise<Hex> => {
    try {
      return await publicClient('uni').sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      if (!/nonce/i.test((e as Error).message)) throw e;
      signed = await signSnipe(d, id); // a lagging node handed us a stale nonce; re-sign once
      return publicClient('uni').sendRawTransaction({ serializedTransaction: signed });
    }
  };
  const sniper = waitForLog({
    client: publicClient('base'),
    address: side(d, 'base').oracle,
    event: eventOf(loadAbi('OutcomeOracle'), 'Reported'),
    args: { marketId: id, kind: KIND_RESOLVE },
    fromBlock: fromBase,
    pollMs: SNIPER_POLL_MS,
    timeoutMs: 60_000,
    onFound: () => {
      sendW = Date.now();
      fire = broadcast();
    },
  }).then(async (hit) => ({ hit, sendW, hash: await fire! }));

  // Callback modes: watch the mirror for the Reactive close.
  const callback: Promise<LogHit> | undefined = cfg.rcActive
    ? waitForLog({
        client: publicClient('uni'),
        address: mirror,
        event: eventOf(marketAbi, 'Resolved'),
        args: { id },
        match: (a) => a.remote === true,
        fromBlock: fromUni,
        pollMs: env.POLL_MS,
        timeoutMs: 90_000,
      })
    : undefined;

  const resolveTx = await sendWrite('base', 'deployer', {
    address: side(d, 'base').oracle,
    abi: loadAbi('OutcomeOracle'),
    functionName: 'resolve',
    args: [id, OUTCOME_YES],
  });
  void waitReceipt('base', resolveTx, 'resolve').catch((e) => log.err(e.message));

  const s = await sniper;
  const w0 = s.hit.wallMs;
  const snipeReceipt = await publicClient('uni').waitForTransactionReceipt({ hash: s.hash, pollingInterval: 250, timeout: 120_000 });
  const included = snipeReceipt.status === 'success';
  const sniperTs = (await getBlockTimes(publicClient('uni'), snipeReceipt.blockNumber)).timestamp;

  let closeW: number;
  let closeTs: bigint;
  let closeTx: Hex;
  if (callback) {
    const h = await callback;
    closeW = h.wallMs;
    closeTs = h.blockTimestamp;
    closeTx = h.txHash;
  } else {
    // M0 keeper: closes the mirror KEEPER_DELAY_S after it saw the result.
    await sleep(Math.max(0, w0 + env.KEEPER_DELAY_S * 1000 - Date.now()));
    const r = await write('uni', 'deployer', { address: mirror, abi: marketAbi, functionName: 'adminClose', args: [id, OUTCOME_YES] });
    closeW = Date.now();
    closeTs = (await getBlockTimes(publicClient('uni'), r.blockNumber)).timestamp;
    closeTx = r.transactionHash;
  }

  const st = await settleMirror(d, id);
  const sniperVoided = st.voidedBettors.includes(addressOf('sniper'));
  const [alice, bob, sniperClaim] = await Promise.all([
    claimMirror(d, id, 'alice'),
    claimMirror(d, id, 'bob'),
    included ? claimMirror(d, id, 'sniper') : Promise.resolve<ClaimResult | undefined>(undefined),
  ]);

  const toU = (x: bigint) => Number(x) / Number(U);
  return {
    round,
    mode,
    sniper_included: included,
    sniper_voided: sniperVoided,
    sniper_pnl: sniperClaim ? toU(sniperClaim.payout - SNIPER_STAKE) : 0,
    alice_pnl: toU(alice.payout - ALICE_STAKE),
    bob_pnl: toU(bob.payout - BOB_STAKE),
    window_wall_ms: closeW - w0,
    window_chain_s: Number(closeTs - s.hit.blockTimestamp),
    sniper_send_after_ms: s.sendW - w0,
    ts0: s.hit.blockTimestamp,
    sniper_ts: sniperTs,
    close_ts: closeTs,
    resolve_tx: s.hit.txHash,
    sniper_tx: s.hash,
    close_tx: closeTx,
    market_id: id,
    sniper_claim_tx: sniperClaim?.tx, // console only (not a CSV column)
  };
}

function summarize(mode: Mode, rows: Record<string, string>[]) {
  const n = rows.length;
  if (!n) return;
  const avg = (k: string) => rows.reduce((a, r) => a + Number(r[k]), 0) / n;
  const incl = rows.filter((r) => r.sniper_included === 'true').length;
  const voided = rows.filter((r) => r.sniper_voided === 'true').length;
  console.log(
    `${c.bold(mode)}  n=${n}  sniper included ${((100 * incl) / n).toFixed(0)}%  voided ${voided}/${incl}  ` +
      `avg sniper P&L ${avg('sniper_pnl').toFixed(1)}  avg Alice P&L ${avg('alice_pnl').toFixed(1)}  avg window ${avg('window_wall_ms').toFixed(0)}ms`,
  );
}

async function main() {
  const d = loadDeployments();
  for (const m of SELECTED) if (!(m in MODES)) throw new Error(`unknown mode ${m}`);
  console.log(c.bold(`LastCall sniper ablation · modes ${SELECTED.join(',')} · ${ROUNDS} rounds/mode · delta ${env.DELTA_S}s · keeper ${env.KEEPER_DELAY_S}s`));

  try {
    for (const mode of SELECTED) {
      const out = `results/sniper-${mode}.csv`;
      console.log(c.bold(`\n— ${mode}: ${MODES[mode].label} —`));
      await setRcPaused(d, !MODES[mode].rcActive);
      const rows: Row[] = APPEND ? (readCsv(out) as Row[]) : [];
      const start = rows.length ? Math.max(...rows.map((r) => Number(r.round))) + 1 : 1;
      for (let i = 0; i < ROUNDS; i++) {
        const round = start + i;
        try {
          const r = await oneRound(d, mode, round);
          rows.push(r);
          if (!NO_SAVE) writeCsv(out, SNIPER_COLUMNS, rows);
          const pnl = Number(r.sniper_pnl);
          const pnlStr = pnl > 0 ? c.red(`+${pnl}`) : pnl < 0 ? c.green(String(pnl)) : c.dim('0');
          log.ok(
            `${mode} #${String(round).padStart(2)}  sniper ${r.sniper_included ? (r.sniper_voided ? c.yellow('in → voided') : c.red('in')) : c.green('rejected')}` +
              `  P&L ${pnlStr}  Alice ${r.alice_pnl}  window ${r.window_wall_ms}ms  sent +${r.sniper_send_after_ms}ms`,
          );
          const links: [string, 'base' | 'uni', unknown][] = [
            ['Base resolve      ', 'base', r.resolve_tx],
            ['Uni sniper bet    ', 'uni', r.sniper_tx],
            [mode === 'M0' ? 'Uni keeper close  ' : 'Uni Reactive close', 'uni', r.close_tx],
            ['Uni sniper claim  ', 'uni', r.sniper_claim_tx],
          ];
          for (const [label, key, h] of links) if (h) console.log(c.dim(`      ${label}  ${txUrl(key, h as Hex)}`));
        } catch (e) {
          log.err(`${mode} round ${round} failed: ${(e as Error).message.split('\n')[0]}`);
          await sleep(3_000);
        }
      }
    }
  } finally {
    await setRcPaused(d, false).catch((e) => log.err(`could not unpause RC: ${(e as Error).message}`));
  }

  if (NO_SAVE) return;
  console.log(c.bold('\nSummary'));
  for (const mode of SELECTED) summarize(mode, readCsv(`results/sniper-${mode}.csv`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
