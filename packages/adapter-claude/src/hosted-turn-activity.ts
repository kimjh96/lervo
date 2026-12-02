// What a Claude Code turn is doing between its visible items (Lervo ADE sessions, "Working
// line"): thinking, waiting for the model, compacting its context, or retrying a failed request.
// Observed with Claude Code 2.1.330 on 2026-12-02: a `system` line of subtype `status` names
// `requesting` before the model's reply starts and `compacting` while the context compacts, a
// `system` line of subtype `api_retry` names each retry's `attempt`, with `max_retries` and
// `retry_delay_ms`, and a thinking block streams
// as a `content_block_start` of type `thinking` up to its `content_block_stop`. Anything else
// leaves the turn simply working, and writing or a running tool shows through the items.
import type { HostedTurnActivity } from "@lervo/adapter-contract";

import { asRecord } from "./normalization-utils.js";
import type { Line } from "./hosted-stream-lines.js";

const THINKING_BLOCKS = new Set(["thinking", "redacted_thinking"]);
const MAX_ATTEMPT = 1000;
const MAX_DELAY_MS = 3_600_000;

/** A whole number from `value` within 1 to `limit`, or undefined when it is none. */
function bounded(value: unknown, limit: number, least = 1): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(Math.max(Math.trunc(value), least), limit);
}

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
      const maxAttempts = bounded(line.max_retries, MAX_ATTEMPT);
      const delayMs = bounded(line.retry_delay_ms, MAX_DELAY_MS, 0);
      this.set({
        state: "retrying",
        attempt: bounded(line.attempt, MAX_ATTEMPT) ?? 1,
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
        ...(delayMs === undefined ? {} : { delayMs }),
      });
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
    // Each value is a few flat fields, so their JSON compares them whole.
    const same = JSON.stringify(next) === JSON.stringify(this.current);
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
