/**
 * Deployment health check (plan Section 7 step 7). Exits 1 if any check fails.
 *   - deployer balances, RC lREACT balance and SYSTEM.debt(rc)
 *   - callback proxy debt(market) and market ETH balance on both chains
 *   - wiring: oracle.market == market, market.oracle == oracle, market callback sender == rc,
 *     rc.oracleOf / rc.marketOf match, rc not paused
 *
 * Usage: npx tsx scripts/health.ts
 */
import { formatEther, type Address } from 'viem';
import { CHAINS, publicClient, SYSTEM_CONTRACT, addressUrl } from './lib/chains.js';
import { loadAbi } from './lib/contracts.js';
import { CHAIN_ID, loadDeployments, side } from './lib/deployments.js';
import { c } from './lib/log.js';
import { account } from './lib/wallets.js';

const debtAbi = [
  {
    type: 'function',
    name: 'debt',
    stateMutability: 'view',
    inputs: [{ name: 'contract_', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;

let failures = 0;
function check(ok: boolean, label: string, detail = '') {
  if (!ok) failures++;
  console.log(`  ${ok ? c.green('PASS') : c.red('FAIL')}  ${label}${detail ? c.dim(`  ${detail}`) : ''}`);
}
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function main() {
  const d = loadDeployments();
  const marketAbi = loadAbi('LastCallMarket');
  const oracleAbi = loadAbi('OutcomeOracle');
  const rcAbi = loadAbi('LastCallReactive');
  const me = account('deployer').address;
  const lasna = publicClient('lasna');
  const rc = d.lasna.reactive;

  console.log(c.bold(`LastCall health — deployed ${d.deployedAt ?? '?'} @ ${d.commit ?? '?'}\n`));

  console.log(c.bold('Lasna'));
  const [rcBal, rcDebt, paused, gas, meL] = await Promise.all([
    lasna.getBalance({ address: rc }),
    lasna.readContract({ address: SYSTEM_CONTRACT, abi: debtAbi, functionName: 'debt', args: [rc] }),
    lasna.readContract({ address: rc, abi: rcAbi, functionName: 'paused' }) as Promise<boolean>,
    lasna.readContract({ address: rc, abi: rcAbi, functionName: 'callbackGasLimit' }) as Promise<bigint>,
    lasna.getBalance({ address: me }),
  ]);
  check(rcBal >= 10n ** 18n, `RC balance ≥ 1 lREACT`, `${formatEther(rcBal)} lREACT  ${addressUrl('lasna', rc)}`);
  check(rcDebt === 0n, 'SYSTEM.debt(rc) == 0', `${rcDebt}`);
  check(!paused, 'rc not paused');
  check(gas >= 100_000n, 'callbackGasLimit ≥ 100k', `${gas}`);
  check(meL >= 10n ** 18n, 'deployer lREACT ≥ 1', formatEther(meL));

  for (const key of ['base', 'uni'] as const) {
    const s = side(d, key);
    const pc = publicClient(key);
    const chainId = CHAIN_ID[key];
    console.log(c.bold(`\n${CHAINS[key].label} (${chainId})`));
    const [mBal, mDebt, oMarket, mOracle, mSender, mUsdc, rcOracle, rcMarket, meBal, cid] = await Promise.all([
      pc.getBalance({ address: s.market }),
      pc.readContract({ address: CHAINS[key].callbackProxy!, abi: debtAbi, functionName: 'debt', args: [s.market] }),
      pc.readContract({ address: s.oracle, abi: oracleAbi, functionName: 'market' }) as Promise<Address>,
      pc.readContract({ address: s.market, abi: marketAbi, functionName: 'oracle' }) as Promise<Address>,
      pc.readContract({ address: s.market, abi: marketAbi, functionName: '_CALLBACK_SENDER' }) as Promise<Address>,
      pc.readContract({ address: s.market, abi: marketAbi, functionName: 'usdc' }) as Promise<Address>,
      lasna.readContract({ address: rc, abi: rcAbi, functionName: 'oracleOf', args: [BigInt(chainId)] }) as Promise<Address>,
      lasna.readContract({ address: rc, abi: rcAbi, functionName: 'marketOf', args: [BigInt(chainId)] }) as Promise<Address>,
      pc.getBalance({ address: me }),
      pc.getChainId(),
    ]);
    check(cid === chainId, 'RPC chain id', `${cid}`);
    check(mBal > 0n, 'market ETH balance > 0 (callback fees)', `${formatEther(mBal)} ETH  ${addressUrl(key, s.market)}`);
    check(mDebt === 0n, 'proxy.debt(market) == 0', `${mDebt}`);
    check(eq(oMarket, s.market), 'oracle.market() == market');
    check(eq(mOracle, s.oracle), 'market.oracle() == oracle');
    check(eq(mSender, rc), 'market callback sender == rc');
    check(eq(mUsdc, s.usdc), 'market.usdc() == usdc');
    check(eq(rcOracle, s.oracle), `rc.oracleOf(${chainId}) == oracle`);
    check(eq(rcMarket, s.market), `rc.marketOf(${chainId}) == market`);
    check(meBal >= 5n * 10n ** 15n, 'deployer ETH ≥ 0.005', formatEther(meBal));
  }

  console.log(`\n${failures === 0 ? c.green('HEALTHY') : c.red(`${failures} check(s) failed`)}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
