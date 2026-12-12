import { randomBytes } from "node:crypto";
import { SiweMessage } from "siwe";
import { verifyMessage, getAddress } from "viem";

/**
 * Sign-In with Ethereum (EIP-4361). The user signs a message in their wallet
 * (MetaMask or another EIP-1193 wallet). The server checks the message and the
 * signature, then consumes a single-use nonce. No key ever reaches the server.
 */

export const NONCE_TTL_MS = 5 * 60_000;
const MESSAGE_MAX_AGE_MS = 5 * 60_000;

export function newSiweNonce(): string {
  return randomBytes(16).toString("hex");
}

/** The domain a message must name: SIWE_DOMAIN if set, otherwise the host of APP_URL. */
export function expectedSiweDomain(): string {
  if (process.env.SIWE_DOMAIN?.trim()) return process.env.SIWE_DOMAIN.trim();
  return new URL(process.env.APP_URL ?? "http://localhost:3000").host;
}

export function allowedChainIds(): number[] {
  const raw = process.env.SIWE_CHAIN_IDS?.trim() || "1,11155111";
  return raw.split(",").map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
}

export type SiweResult = { ok: true; address: `0x${string}`; chainId: number; nonce: string } | { ok: false; reason: string };

/**
 * Checks everything except the nonce's freshness in the database: the message
 * format, domain, origin, chain, time window and the wallet's signature.
 */
export async function verifySiweMessage(message: string, signature: string, now = Date.now()): Promise<SiweResult> {
  let parsed: SiweMessage;
  try {
    parsed = new SiweMessage(message);
  } catch {
    return { ok: false, reason: "The sign-in message is malformed." };
  }
  if (parsed.domain !== expectedSiweDomain()) {
    return { ok: false, reason: `The message is for a different site (${parsed.domain}).` };
  }
  const appOrigin = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;
  if (new URL(parsed.uri).origin !== appOrigin) {
    return { ok: false, reason: "The message names a different address for this site." };
  }
  if (!allowedChainIds().includes(parsed.chainId)) {
    return { ok: false, reason: `Chain ${parsed.chainId} is not allowed on this site.` };
  }
  const issued = Date.parse(parsed.issuedAt ?? "");
  if (!Number.isFinite(issued) || Math.abs(now - issued) > MESSAGE_MAX_AGE_MS) {
    return { ok: false, reason: "The sign-in message is too old. Try again." };
  }
  if (parsed.expirationTime && Date.parse(parsed.expirationTime) <= now) {
    return { ok: false, reason: "The sign-in message has expired." };
  }
  if (parsed.notBefore && Date.parse(parsed.notBefore) > now) {
    return { ok: false, reason: "The sign-in message is not valid yet." };
  }
  let address: `0x${string}`;
  try {
    address = getAddress(parsed.address);
  } catch {
    return { ok: false, reason: "The wallet address is not valid." };
  }
  const valid = await verifyMessage({ address, message, signature: signature as `0x${string}` }).catch(() => false);
  if (!valid) return { ok: false, reason: "The signature does not match the wallet address." };
  return { ok: true, address, chainId: parsed.chainId, nonce: parsed.nonce };
}

/** The message a wallet signs. Built on the server so the domain, nonce and chain are fixed. */
export function buildSiweMessage(address: string, chainId: number, nonce: string, now = Date.now()): string {
  const appUrl = new URL(process.env.APP_URL ?? "http://localhost:3000");
  return new SiweMessage({
    domain: expectedSiweDomain(),
    address: getAddress(address),
    statement: "Sign in to SmartScribe. This signature does not cost gas or move funds.",
    uri: appUrl.origin,
    version: "1",
    chainId,
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + NONCE_TTL_MS).toISOString(),
  }).prepareMessage();
}
