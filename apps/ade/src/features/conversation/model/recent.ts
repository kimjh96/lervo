import { type ConversationWindow, settled } from "./window";

/** What the kept windows may hold at most, estimated from everything their items hold. */
const BUDGET_BYTES = 8 * 1024 * 1024;
/** Two bytes for each UTF-16 code unit of text, as WebKit stores text beyond Latin-1. */
const CHARACTER_BYTES = 2;
/** What a value costs besides its text: its place in the object or list that holds it, and its header. */
const VALUE_BYTES = 48;

/**
 * The estimated memory of a value and all it holds. It walks the whole value instead of naming the
 * fields that matter, so a field an item gains later counts too: a conversation of agents is mostly
 * the output previews of their tools, not the text of its messages (pli_8321c313).
 */
function bytesOf(value: unknown): number {
  if (typeof value === "string") return VALUE_BYTES + value.length * CHARACTER_BYTES;
  let bytes = VALUE_BYTES;
  if (typeof value === "object" && value !== null)
    for (const held of Object.values(value)) bytes += bytesOf(held);
  return bytes;
}

/**
 * Windows of conversations that closed recently, which show again when reopening one fails. It is
 * an LRU cache bounded by estimated bytes (ADE performance, "Caches are LRU by bytes"): remembering a
 * window forgets the least recently remembered ones until the rest fit.
 */
export class RecentWindows {
  private readonly windows = new Map<string, { window: ConversationWindow; bytes: number }>();
  private total = 0;

  constructor(private readonly budget = BUDGET_BYTES) {}

  get(sessionId: string): ConversationWindow | undefined {
    return this.windows.get(sessionId)?.window;
  }

  remember(sessionId: string, closing: ConversationWindow): void {
    this.forget(sessionId);
    const window = settled(closing);
    const bytes = bytesOf(window.items);
    if (window.items.length === 0 || bytes > this.budget) return;
    this.windows.set(sessionId, { window, bytes });
    this.total += bytes;
    for (const oldest of this.windows.keys()) {
      if (this.total <= this.budget) break;
      this.forget(oldest);
    }
  }

  private forget(sessionId: string): void {
    const kept = this.windows.get(sessionId);
    if (kept === undefined) return;
    this.windows.delete(sessionId);
    this.total -= kept.bytes;
  }
}
