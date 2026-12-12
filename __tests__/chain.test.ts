import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { readOwner, rpcUrlFor, parseAddress } from "@/lib/chain";

/**
 * A local JSON-RPC server that answers eth_call the way a node does: the return
 * value is ABI-encoded (a 32-byte word). It stands in for an RPC provider, which
 * this environment cannot reach.
 */
let server: http.Server;
let url: string;
let reply: (data: string) => { result?: string; error?: { message: string } };
const OWNER = "0x00000000000000000000000000000000000000aa";

beforeAll(async () => {
  reply = () => ({ result: "0x" + "0".repeat(24) + OWNER.slice(2) });
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const rpc = JSON.parse(body);
      const out = reply(rpc.method);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, ...out }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address() as { port: number };
  url = `http://127.0.0.1:${addr.port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("readOwner", () => {
  const CONTRACT = "0x1111111111111111111111111111111111111111" as const;

  it("decodes owner() from the chain's answer", async () => {
    const r = await readOwner(CONTRACT, 11155111, url);
    expect(r.owner?.toLowerCase()).toBe(OWNER);
    expect(r.reason).toBeUndefined();
  });

  it("reports the zero address as no owner, with a reason", async () => {
    reply = () => ({ result: "0x" + "0".repeat(64) });
    const r = await readOwner(CONTRACT, 11155111, url);
    expect(r.owner).toBeNull();
    expect(r.reason).toMatch(/zero address/);
  });

  it("returns a reason, not an exception, when the node reports an error", async () => {
    reply = () => ({ error: { message: "execution reverted" } });
    const r = await readOwner(CONTRACT, 11155111, url);
    expect(r.owner).toBeNull();
    expect(r.reason).toMatch(/could not be read/);
  });

  it("uses RPC_URL_<chainId> from the environment", () => {
    process.env.RPC_URL_11155111 = "https://rpc.example";
    expect(rpcUrlFor(11155111)).toBe("https://rpc.example");
    expect(rpcUrlFor(999999)).toBeNull();
    delete process.env.RPC_URL_11155111;
  });

  it("accepts only valid addresses", () => {
    expect(parseAddress(CONTRACT)).toBe(CONTRACT);
    expect(parseAddress("0x123")).toBeNull();
    expect(parseAddress("not an address")).toBeNull();
  });
});
