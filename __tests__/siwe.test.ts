import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { buildSiweMessage, verifySiweMessage, newSiweNonce, allowedChainIds, expectedSiweDomain } from "@/lib/siwe";

const ENV = ["APP_URL", "SIWE_DOMAIN", "SIWE_CHAIN_IDS"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.APP_URL = "https://smartscribe.example";
  delete process.env.SIWE_DOMAIN;
  delete process.env.SIWE_CHAIN_IDS;
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const wallet = privateKeyToAccount(generatePrivateKey());
const NOW = 1_800_000_000_000;

async function signed(overrides: { chainId?: number; now?: number } = {}) {
  const message = buildSiweMessage(wallet.address, overrides.chainId ?? 1, newSiweNonce(), overrides.now ?? NOW);
  const signature = await wallet.signMessage({ message });
  return { message, signature };
}

describe("Sign-In with Ethereum verification", () => {
  it("accepts a message the wallet signed for this site", async () => {
    const { message, signature } = await signed();
    const r = await verifySiweMessage(message, signature, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.address).toBe(wallet.address);
      expect(r.chainId).toBe(1);
    }
  });

  it("refuses a signature made by a different wallet", async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    const message = buildSiweMessage(wallet.address, 1, newSiweNonce(), NOW);
    const signature = await other.signMessage({ message });
    const r = await verifySiweMessage(message, signature, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/does not match/);
  });

  it("refuses a message for another site (domain)", async () => {
    const message = buildSiweMessage(wallet.address, 1, newSiweNonce(), NOW).replace("smartscribe.example", "phishing.example");
    const signature = await wallet.signMessage({ message });
    const r = await verifySiweMessage(message, signature, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/different site/);
  });

  it("refuses a chain that is not allowed on this site", async () => {
    const { message, signature } = await signed({ chainId: 137 });
    const r = await verifySiweMessage(message, signature, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/Chain 137/);
  });

  it("refuses a message whose issue time is too far from now", async () => {
    const { message, signature } = await signed({ now: NOW - 60 * 60_000 });
    const r = await verifySiweMessage(message, signature, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/too old/);
  });

  it("refuses a message after its expiry time", async () => {
    const { message, signature } = await signed();
    const r = await verifySiweMessage(message, signature, NOW + 10 * 60_000);
    expect(r.ok).toBe(false);
  });

  it("refuses a malformed message", async () => {
    const r = await verifySiweMessage("not a siwe message", "0x00", NOW);
    expect(r.ok).toBe(false);
  });

  it("uses SIWE_DOMAIN and SIWE_CHAIN_IDS when they are set", () => {
    process.env.SIWE_DOMAIN = "app.example";
    process.env.SIWE_CHAIN_IDS = "11155111, 8453";
    expect(expectedSiweDomain()).toBe("app.example");
    expect(allowedChainIds()).toEqual([11155111, 8453]);
  });

  it("issues nonces of 128 random bits, unique each time", () => {
    const a = newSiweNonce();
    const b = newSiweNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});
