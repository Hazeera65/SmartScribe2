/**
 * Sign-In with Ethereum checks over HTTP, with real signatures from a wallet.
 * Uses the publicly known Anvil test key #0 (it holds no funds and exists only
 * so tests can sign). The owner check reads from scripts/harness/mock-rpc.py,
 * which serves that same address as the owner.
 */
import { privateKeyToAccount } from "viem/accounts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3500";
const CHAIN = Number(process.env.CHAIN_ID ?? 11155111);
const ANVIL0 = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const OTHER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const THIRD = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  (${detail})` : ""}`);
};

async function post(path: string, body: unknown, cookie?: string) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "10.77.7.7", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  const set = res.headers.get("set-cookie") ?? "";
  const session = set.match(/sw_session=([^;]+)/)?.[1];
  return { status: res.status, data, session };
}

async function challenge(account: { address: string }, chainId = CHAIN) {
  return post("/api/auth/siwe/challenge", { address: account.address, chainId });
}

async function signIn(account: typeof ANVIL0, chainId = CHAIN) {
  const c = await challenge(account, chainId);
  const signature = await account.signMessage({ message: c.data.message });
  return { ...(await post("/api/auth/siwe/verify", { message: c.data.message, signature })), message: c.data.message, signature };
}

(async () => {
  // Challenges: an allowed chain gets a message; a disallowed one is refused.
  const c1 = await challenge(ANVIL0);
  check("a challenge is issued for an allowed chain", c1.status === 200 && String(c1.data.message).includes("Sign in to SmartScribe"), `status ${c1.status}`);
  const c2 = await challenge(ANVIL0, 137);
  check("a challenge for a disallowed chain is refused", c2.status === 400, `status ${c2.status}`);

  // Sign in with a real signature.
  const ok = await signIn(ANVIL0);
  check("a signed message signs the wallet in", ok.status === 200 && Boolean(ok.session), `status ${ok.status}`);
  check("the account is created for the wallet, with no email", ok.data.user?.wallet?.toLowerCase() === ANVIL0.address.toLowerCase() && ok.data.user?.email === null);

  // The same message cannot be used twice.
  const replay = await post("/api/auth/siwe/verify", { message: ok.message, signature: ok.signature });
  check("a used sign-in message is refused on replay", replay.status === 401, `status ${replay.status}`);

  // A tampered message (a different chain) fails the signature check.
  const tampered = (ok.message as string).replace(`Chain ID: ${CHAIN}`, "Chain ID: 1");
  const tamperedRes = await post("/api/auth/siwe/verify", { message: tampered, signature: ok.signature });
  check("a tampered message is refused", tamperedRes.status === 401, `status ${tamperedRes.status}`);

  // A signature from another wallet over this wallet's message is refused.
  const c3 = await challenge(ANVIL0);
  const forged = await OTHER.signMessage({ message: c3.data.message });
  const forgedRes = await post("/api/auth/siwe/verify", { message: c3.data.message, signature: forged });
  check("a signature from a different wallet is refused", forgedRes.status === 401, `status ${forgedRes.status}`);

  // The session identifies the wallet.
  const me = await fetch(BASE + "/api/auth/me", { headers: { cookie: `sw_session=${ok.session}`, "x-forwarded-for": "10.77.7.7" } });
  const meBody = await me.json();
  check("the session returns the signed-in wallet", meBody.user?.wallet?.toLowerCase() === ANVIL0.address.toLowerCase(), JSON.stringify(meBody.user));

  // The owner check: the mock RPC reports Anvil #0 as owner, so the signed-in wallet is the owner.
  const owner = await post("/api/chain/owner", { contract: "0x1111111111111111111111111111111111111111", chainId: CHAIN }, `sw_session=${ok.session}`);
  check("owner() is read through the configured RPC", owner.status === 200 && owner.data.owner?.toLowerCase() === ANVIL0.address.toLowerCase(), `status ${owner.status} ${JSON.stringify(owner.data)}`);
  check("the signed-in wallet is reported as the owner", owner.data.signedInWalletIsOwner === true, JSON.stringify(owner.data));
  const noRpc = await post("/api/chain/owner", { contract: "0x1111111111111111111111111111111111111111", chainId: 1 });
  check("a chain without an RPC endpoint says so", noRpc.status === 503 || noRpc.status === 400, `status ${noRpc.status}`);

  // Linking: an email account links a wallet; the wallet cannot then be linked to a second account.
  const email = `link-${Date.now()}@example.test`;
  const reg = await post("/api/auth/register", { email, password: "link-password-123" });
  const linkSession = reg.session;
  const lc = await challenge(THIRD);
  const lsig = await THIRD.signMessage({ message: lc.data.message });
  const linked = await post("/api/auth/siwe/link", { message: lc.data.message, signature: lsig }, `sw_session=${linkSession}`);
  check("a wallet links to a signed-in account", linked.status === 200 && linked.data.linked === true, `status ${linked.status}`);
  const other = await post("/api/auth/register", { email: `other-${Date.now()}@example.test`, password: "other-password-123" });
  const lc2 = await challenge(THIRD);
  const lsig2 = await THIRD.signMessage({ message: lc2.data.message });
  const taken = await post("/api/auth/siwe/link", { message: lc2.data.message, signature: lsig2 }, `sw_session=${other.session}`);
  check("a wallet already linked elsewhere is refused", taken.status === 400, `status ${taken.status}`);

  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("siwe-check crashed:", err);
  process.exit(1);
});
