import { createPublicClient, defineChain, http, type Chain, type PublicClient } from 'viem';
import { baseSepolia, sepolia, unichainSepolia } from 'viem/chains';
import { env } from './config.js';

/** Reactive Lasna testnet (not shipped with viem). */
export const lasna = defineChain({
  id: 5318007,
  name: 'Reactive Lasna',
  nativeCurrency: { name: 'Lasna REACT', symbol: 'lREACT', decimals: 18 },
  rpcUrls: { default: { http: ['https://lasna-rpc.rnk.dev/'] } },
  blockExplorers: { default: { name: 'Reactscan', url: 'https://lasna.reactscan.net' } },
  testnet: true,
});

export type ChainKey = 'base' | 'uni' | 'lasna' | 'sepolia';

export interface ChainInfo {
  key: ChainKey;
  label: string;
  chain: Chain;
  rpc: string;
  explorer: string;
  /** Reactive callback proxy on destination chains (Section 3.1). */
  callbackProxy?: `0x${string}`;
}

export const CHAINS: Record<ChainKey, ChainInfo> = {
  base: {
    key: 'base',
    label: 'Base',
    chain: baseSepolia,
    rpc: env.BASE_SEPOLIA_RPC,
    explorer: 'https://sepolia.basescan.org',
    callbackProxy: '0x476F44b11F5C942c58f4c8E3d0300E5710743585',
  },
  uni: {
    key: 'uni',
    label: 'Uni',
    chain: unichainSepolia,
    rpc: env.UNICHAIN_SEPOLIA_RPC,
    explorer: 'https://sepolia.uniscan.xyz',
    callbackProxy: '0x775c9B990ADe401060B78D0e98684eEf8d2466C1',
  },
  lasna: {
    key: 'lasna',
    label: 'Lasna',
    chain: lasna,
    rpc: env.LASNA_RPC,
    explorer: 'https://lasna.reactscan.net',
  },
  sepolia: {
    key: 'sepolia',
    label: 'Sepolia',
    chain: sepolia,
    rpc: env.ETH_SEPOLIA_RPC,
    explorer: 'https://sepolia.etherscan.io',
  },
};

export const SYSTEM_CONTRACT = '0x8888888888888888888888888888888888888888' as const;

const clients = new Map<ChainKey, PublicClient>();

/** Cached public client per chain. Polling is done manually in watch.ts, so viem's own polling is not used. */
export function publicClient(key: ChainKey): PublicClient {
  let c = clients.get(key);
  if (!c) {
    const info = CHAINS[key];
    c = createPublicClient({ chain: info.chain, transport: http(info.rpc, { retryCount: 2, timeout: 15_000 }) });
    clients.set(key, c);
  }
  return c;
}

export function txUrl(key: ChainKey, hash: string): string {
  return `${CHAINS[key].explorer}/tx/${hash}`;
}

export function addressUrl(key: ChainKey, address: string): string {
  return `${CHAINS[key].explorer}/address/${address}`;
}
