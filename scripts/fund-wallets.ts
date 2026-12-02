/**
 * Prepares the bettor wallets (Alice, Bob, Sniper = idx 1..3) on Base and Unichain:
 *   1. tops up native ETH from the deployer to FUND_ETH (default 0.003; a bet costs ~0.00001 ETH)
 *   2. mints mUSDC (public testnet mint) up to MINT_USDC
 *   3. approves the market for max mUSDC
 * Idempotent: only acts where a balance/allowance is short.
 *
 * Usage: npx tsx scripts/fund-wallets.ts
 */
import { formatEther, maxUint256, parseEther, type Address } from 'viem';
import { CHAINS, publicClient } from './lib/chains.js';
import { loadAbi } from './lib/contracts.js';
import { loadDeployments, side } from './lib/deployments.js';
import { c, log } from './lib/log.js';
import { sendValue, write } from './lib/tx.js';
import { account, type Role } from './lib/wallets.js';

const FUND_ETH = parseEther(process.env.FUND_ETH || '0.003');
const MINT_USDC = BigInt(process.env.MINT_USDC || '1000000') * 10n ** 6n;
const BETTORS: Role[] = ['alice', 'bob', 'sniper'];

async function main() {
  const d = loadDeployments();
  const usdcAbi = loadAbi('MockUSDC');
  for (const key of ['base', 'uni'] as const) {
    const s = side(d, key);
    const pc = publicClient(key);
    console.log(c.bold(`\n${CHAINS[key].label}`));
    for (const role of BETTORS) {
      const who = account(role).address;
      const eth = await pc.getBalance({ address: who });
      if (eth < FUND_ETH) {
        const r = await sendValue(key, 'deployer', who, FUND_ETH - eth);
        log.ok(`${role}: +${formatEther(FUND_ETH - eth)} ETH  ${r.transactionHash}`);
      } else log.info(`${role}: ETH ok (${formatEther(eth)})`);

      const bal = (await pc.readContract({ address: s.usdc, abi: usdcAbi, functionName: 'balanceOf', args: [who] })) as bigint;
      if (bal < MINT_USDC / 10n) {
        const r = await write(key, 'deployer', { address: s.usdc, abi: usdcAbi, functionName: 'mint', args: [who, MINT_USDC - bal] });
        log.ok(`${role}: minted ${(MINT_USDC - bal) / 10n ** 6n} mUSDC  ${r.transactionHash}`);
      } else log.info(`${role}: mUSDC ok (${bal / 10n ** 6n})`);

      const allowance = (await pc.readContract({
        address: s.usdc,
        abi: usdcAbi,
        functionName: 'allowance',
        args: [who, s.market as Address],
      })) as bigint;
      if (allowance < maxUint256 / 2n) {
        const r = await write(key, role, { address: s.usdc, abi: usdcAbi, functionName: 'approve', args: [s.market, maxUint256] });
        log.ok(`${role}: approved market  ${r.transactionHash}`);
      } else log.info(`${role}: allowance ok`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
