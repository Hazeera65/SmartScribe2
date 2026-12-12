import { createPublicClient, getAddress, http, isAddress } from "viem";

/**
 * Read-only chain access. Calls a contract's owner() through an RPC endpoint the
 * server operator configures per chain (RPC_URL_<chainId>). Nothing is signed or sent.
 */

export const OWNABLE_ABI = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
] as const;

export function rpcUrlFor(chainId: number): string | null {
  const url = process.env[`RPC_URL_${chainId}`]?.trim();
  return url ? url : null;
}

export function parseAddress(value: string): `0x${string}` | null {
  if (!isAddress(value, { strict: false })) return null;
  return getAddress(value);
}

export type OwnerResult = { owner: `0x${string}` | null; reason?: string };

/** Reads owner(). Returns a reason, not an exception, when the contract has no owner() or the call fails. */
export async function readOwner(contract: `0x${string}`, chainId: number, rpcUrl: string): Promise<OwnerResult> {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 10_000, retryCount: 1 }) });
  try {
    const owner = await client.readContract({ address: contract, abi: OWNABLE_ABI, functionName: "owner" });
    if (owner === "0x0000000000000000000000000000000000000000") {
      return { owner: null, reason: "The contract reports the zero address as owner (ownership renounced or never set)." };
    }
    return { owner: getAddress(owner) };
  } catch (err) {
    return { owner: null, reason: `owner() could not be read on chain ${chainId}: ${(err as Error).message.split("\n")[0]}` };
  }
}
