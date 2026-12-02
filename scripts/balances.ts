/**
 * Prints the role addresses derived from MNEMONIC (Section 3.4) and their balances on every chain,
 * checking the deployer against the target balances in Section 3.2.
 *
 * Usage: npx tsx scripts/balances.ts
 */
import { formatEther } from 'viem';
import { CHAINS, publicClient, type ChainKey } from './lib/chains.js';
import { c } from './lib/log.js';
import { account, ROLES, type Role } from './lib/wallets.js';

const TARGETS: Partial<Record<ChainKey, number>> = { base: 0.15, uni: 0.15, lasna: 15 };
const KEYS: ChainKey[] = ['base', 'uni', 'lasna', 'sepolia'];

async function main() {
  const roles = Object.keys(ROLES) as Role[];
  console.log(c.bold('Role'.padEnd(10) + 'Address'.padEnd(44) + KEYS.map((k) => CHAINS[k].label.padStart(12)).join('')));
  let allOk = true;
  for (const role of roles) {
    const addr = account(role).address;
    const bals = await Promise.all(
      KEYS.map((k) => publicClient(k).getBalance({ address: addr }).then(formatEther).catch(() => 'rpc-err')),
    );
    const cells = bals.map((b, i) => {
      const target = role === 'deployer' ? TARGETS[KEYS[i]] : undefined;
      const s = (b === 'rpc-err' ? b : Number(b).toFixed(4)).padStart(12);
      if (target === undefined) return s;
      const ok = b !== 'rpc-err' && Number(b) >= target;
      if (!ok) allOk = false;
      return ok ? c.green(s) : c.red(s);
    });
    console.log(role.padEnd(10) + addr.padEnd(44) + cells.join(''));
  }
  console.log(
    `\nDeployer targets: Base ≥ ${TARGETS.base} ETH, Unichain ≥ ${TARGETS.uni} ETH, Lasna ≥ ${TARGETS.lasna} lREACT → ${allOk ? c.green('OK') : c.yellow('NOT YET')}`,
  );
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
