// What a Claude Code turn is doing between its visible items (Lervo ADE sessions, "Working
// line"): thinking, waiting for the model, compacting its context, or retrying a failed request.
// Observed with Claude Code 2.1.330 on 2026-12-02: a `system` line of subtype `status` names
// `requesting` before the model's reply starts and `compacting` while the context compacts, a
// `system` line of subtype `api_retry` names each retry's `attempt`, and a thinking block streams
// as a `content_block_start` of type `thinking` up to its `content_block_stop`. Anything else
// leaves the turn simply working, and writing or a running tool shows through the items.
import type { HostedTurnActivity } from "@lervo/adapter-contract";

import { asRecord } from "./normalization-utils.js";
import type { Line } from "./hosted-stream-lines.js";

const THINKING_BLOCKS = new Set(["thinking", "redacted_thinking"]);
const MAX_ATTEMPT = 1000;

export class ClaudeTurnActivity {
  private current: HostedTurnActivity = { state: "working" };
  private changed = false;
  /** The index of the thinking block that streams, if any. */
  private thinkingBlock: number | null = null;

  /** Reads one decoded line of the main conversation; a subagent's lines never reach it. */
  observe(line: Line): void {
    if (line.type === "system" && line.subtype === "status") {
      if (line.status === "requesting") this.set({ state: "waiting" });
      else if (line.status === "compacting") this.set({ state: "compacting" });
      else this.set({ state: "working" });
      return;
    }
    if (line.type === "system" && line.subtype === "api_retry") {
      const attempt = typeof line.attempt === "number" ? Math.trunc(line.attempt) : 0;
      this.set({ state: "retrying", attempt: Math.min(Math.max(attempt, 1), MAX_ATTEMPT) });
      return;
    }
    if (line.type === "result") {
      this.thinkingBlock = null;
      this.set({ state: "working" });
      return;
    }
    if (line.type === "stream_event") this.streamEvent(asRecord(line.event));
  }

  private streamEvent(event: Line | undefined): void {
    const index = typeof event?.index === "number" ? event.index : null;
    switch (event?.type) {
      case "message_start":
        this.set({ state: "working" });
        return;
      case "content_block_start":
        if (THINKING_BLOCKS.has(String(asRecord(event.content_block)?.type))) {
          this.thinkingBlock = index;
          this.set({ state: "thinking" });
        } else this.set({ state: "working" });
        return;
      case "content_block_stop":
        if (index !== null && index === this.thinkingBlock) {
          this.thinkingBlock = null;
          this.set({ state: "working" });
        }
        return;
      default:
        return;
    }
  }

  private set(next: HostedTurnActivity): void {
    const same =
      next.state === this.current.state &&
      (next.state !== "retrying" ||
        (this.current.state === "retrying" && next.attempt === this.current.attempt));
    this.current = next;
    if (!same) this.changed = true;
  }

  /** What the turn does now, when it changed since the last call; null otherwise. */
  take(): HostedTurnActivity | null {
    if (!this.changed) return null;
    this.changed = false;
    return this.current;
  }
}
