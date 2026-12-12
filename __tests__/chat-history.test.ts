import { describe, expect, it } from "vitest";
import {
  clearChatHistory,
  hashContract,
  loadChatHistory,
  MAX_STORED_MESSAGES,
  saveChatHistory,
  CHAT_HISTORY_KEY,
} from "@/lib/chat-history";

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    raw: data,
  };
}

describe("chat history", () => {
  it("restores the messages for the same contract", () => {
    const s = fakeStorage();
    const h = hashContract("contract A {}");
    saveChatHistory(s, h, [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
    expect(loadChatHistory(s, h)).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ]);
  });

  it("does not show another contract's conversation", () => {
    const s = fakeStorage();
    saveChatHistory(s, hashContract("contract A {}"), [{ role: "user", content: "about A" }]);
    expect(loadChatHistory(s, hashContract("contract B {}"))).toEqual([]);
  });

  it("keeps only the most recent messages", () => {
    const s = fakeStorage();
    const h = hashContract("x");
    const many = Array.from({ length: MAX_STORED_MESSAGES + 10 }, (_, i) => ({ role: "user" as const, content: `m${i}` }));
    saveChatHistory(s, h, many);
    const loaded = loadChatHistory(s, h);
    expect(loaded).toHaveLength(MAX_STORED_MESSAGES);
    expect(loaded[loaded.length - 1].content).toBe(`m${MAX_STORED_MESSAGES + 9}`);
  });

  it("ignores corrupted or malformed stored data", () => {
    const s = fakeStorage();
    s.setItem(CHAT_HISTORY_KEY, "{not json");
    expect(loadChatHistory(s, "h")).toEqual([]);
    s.setItem(CHAT_HISTORY_KEY, JSON.stringify({ contractHash: "h", messages: [{ role: "system", content: "x" }, { role: "user", content: "ok" }] }));
    expect(loadChatHistory(s, "h")).toEqual([{ role: "user", content: "ok" }]);
  });

  it("clears the stored history", () => {
    const s = fakeStorage();
    saveChatHistory(s, "h", [{ role: "user", content: "x" }]);
    clearChatHistory(s);
    expect(loadChatHistory(s, "h")).toEqual([]);
  });

  it("produces different hashes for different sources", () => {
    expect(hashContract("contract A {}")).not.toBe(hashContract("contract B {}"));
    expect(hashContract("same")).toBe(hashContract("same"));
  });
});
