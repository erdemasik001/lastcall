import type { Address } from 'viem';
import type { ChainKey } from './chains.js';
import { readJson } from './config.js';

export interface SideDeployment {
  chainId: number;
  usdc: Address;
  oracle: Address;
  market: Address;
}

export interface Deployments {
  baseSepolia: SideDeployment;
  unichainSepolia: SideDeployment;
  lasna: { chainId: number; reactive: Address };
  deployedAt?: string;
  commit?: string;
}

export function loadDeployments(): Deployments {
  return readJson<Deployments>(process.env.DEPLOYMENTS || 'deployments/testnet.json');
}

/** Base / Unichain side of the deployment by chain key. */
export function side(d: Deployments, key: Extract<ChainKey, 'base' | 'uni'>): SideDeployment {
  return key === 'base' ? d.baseSepolia : d.unichainSepolia;
}

export const CHAIN_ID: Record<'base' | 'uni', number> = { base: 84532, uni: 1301 };
export const KIND_SUSPEND = 1;
export const KIND_RESOLVE = 2;
export const OUTCOME_NO = 0;
export const OUTCOME_YES = 1;
export const OUTCOME_INVALID = 2;
export const KIND_NAME: Record<number, string> = { 1: 'SUSPEND', 2: 'RESOLVE' };
