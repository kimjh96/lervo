import { describe, expect, it } from "vitest";

import { reportsActivity } from "@lervo/adapter-contract";

import { ClaudeHostedStreamDecoder } from "../src/index.js";

const encoder = new TextEncoder();

function line(value: unknown): Uint8Array {
  return encoder.encode(`${JSON.stringify(value)}\n`);
}

const status = (value: string | null) => line({ type: "system", subtype: "status", status: value });
const stream = (event: Record<string, unknown>) =>
  line({ type: "stream_event", event, parent_tool_use_id: null });

describe("what a Claude Code turn does between its items", () => {
  it("names waiting, thinking, compacting, and retrying, and working when it observes nothing", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 1);
    expect(reportsActivity(decoder)).toBe(true);
    expect(decoder.takeActivity()).toBeNull();

    // As Claude Code 2.1.330 wrote it on 2026-12-02, before the model's reply started.
    decoder.output(status("requesting"));
    expect(decoder.takeActivity()).toEqual({ state: "waiting" });
    expect(decoder.takeActivity()).toBeNull();

    decoder.output(stream({ type: "message_start", message: {} }));
    expect(decoder.takeActivity()).toEqual({ state: "working" });

    decoder.output(
      stream({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
    );
    expect(decoder.takeActivity()).toEqual({ state: "thinking" });
    // A stop of another block leaves the thinking as it is; the thinking block's own stop ends it.
    decoder.output(stream({ type: "content_block_stop", index: 3 }));
    expect(decoder.takeActivity()).toBeNull();
    decoder.output(stream({ type: "content_block_stop", index: 0 }));
    expect(decoder.takeActivity()).toEqual({ state: "working" });

    decoder.output(status("compacting"));
    expect(decoder.takeActivity()).toEqual({ state: "compacting" });
    decoder.output(status(null));
    expect(decoder.takeActivity()).toEqual({ state: "working" });

    decoder.output(
      line({
        type: "system",
        subtype: "api_retry",
        attempt: 2,
        max_retries: 10,
        retry_delay_ms: 1200,
      }),
    );
    expect(decoder.takeActivity()).toEqual({
      state: "retrying",
      attempt: 2,
      maxAttempts: 10,
      delayMs: 1200,
    });
    decoder.output(line({ type: "system", subtype: "api_retry", attempt: 3, max_retries: 10 }));
    expect(decoder.takeActivity()).toEqual({ state: "retrying", attempt: 3, maxAttempts: 10 });

    decoder.output(line({ type: "result", subtype: "success", is_error: false, result: "" }));
    expect(decoder.takeActivity()).toEqual({ state: "working" });
  });

  it("names a retry's limit and wait only when Claude Code does, within their bounds", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 1);
    decoder.output(line({ type: "system", subtype: "api_retry", attempt: 1 }));
    expect(decoder.takeActivity()).toEqual({ state: "retrying", attempt: 1 });
    decoder.output(
      line({
        type: "system",
        subtype: "api_retry",
        attempt: 2,
        max_retries: "ten",
        retry_delay_ms: Number.NaN,
      }),
    );
    expect(decoder.takeActivity()).toEqual({ state: "retrying", attempt: 2 });
    decoder.output(
      line({
        type: "system",
        subtype: "api_retry",
        attempt: 3,
        max_retries: 5000,
        retry_delay_ms: -5,
      }),
    );
    expect(decoder.takeActivity()).toEqual({
      state: "retrying",
      attempt: 3,
      maxAttempts: 1000,
      delayMs: 0,
    });
    decoder.output(
      line({ type: "system", subtype: "api_retry", attempt: 4, retry_delay_ms: 7_200_000.5 }),
    );
    expect(decoder.takeActivity()).toEqual({ state: "retrying", attempt: 4, delayMs: 3_600_000 });
  });

  it("decodes no conversation item and starts no turn for a status line alone", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 1);
    // Outside a turn, such as a compaction the person asked for, a status line is no output that
    // could make the session look busy to the room's batching.
    expect(decoder.output(status("compacting"))).toEqual([]);
    expect(decoder.output(line({ type: "system", subtype: "api_retry", attempt: 1 }))).toEqual([]);
  });

  it("ignores a subagent's thinking, which is not the turn's own", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 1);
    decoder.output(
      line({
        type: "stream_event",
        parent_tool_use_id: "toolu_1",
        event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      }),
    );
    expect(decoder.takeActivity()).toBeNull();
  });
});
