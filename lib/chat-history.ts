import type { ChatMessage } from "@/types/analysis";

/**
 * Chat history kept in the user's own browser (localStorage), so it survives
 * closing the tab. It never goes to the server. It is keyed by a hash of the
 * contract source, so a conversation is shown only for the contract it was about.
 */

export const CHAT_HISTORY_KEY = "smartscribe:chatHistory";
export const MAX_STORED_MESSAGES = 50;

interface StoredChat {
  contractHash: string;
  messages: ChatMessage[];
}

/** FNV-1a over the source. Used only to tell contracts apart, not for security. */
export function hashContract(source: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    h ^= source.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0") + "-" + source.length.toString(36);
}

function isMessage(v: unknown): v is ChatMessage {
  return (
    typeof v === "object" &&
    v !== null &&
    ((v as ChatMessage).role === "user" || (v as ChatMessage).role === "assistant") &&
    typeof (v as ChatMessage).content === "string"
  );
}

/** Returns the stored messages for this contract, or [] when none match or the data is unreadable. */
export function loadChatHistory(storage: Pick<Storage, "getItem">, contractHash: string): ChatMessage[] {
  try {
    const raw = storage.getItem(CHAT_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredChat>;
    if (parsed.contractHash !== contractHash || !Array.isArray(parsed.messages)) return [];
    return parsed.messages.filter(isMessage).slice(-MAX_STORED_MESSAGES);
  } catch {
    return [];
  }
}

/** Saves the most recent messages. Storage failures (full or disabled) are ignored. */
export function saveChatHistory(storage: Pick<Storage, "setItem">, contractHash: string, messages: ChatMessage[]): void {
  try {
    const data: StoredChat = { contractHash, messages: messages.slice(-MAX_STORED_MESSAGES) };
    storage.setItem(CHAT_HISTORY_KEY, JSON.stringify(data));
  } catch {
    // Private mode or a full quota: the chat still works, it just won't be remembered.
  }
}

export function clearChatHistory(storage: Pick<Storage, "removeItem">): void {
  try {
    storage.removeItem(CHAT_HISTORY_KEY);
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}
