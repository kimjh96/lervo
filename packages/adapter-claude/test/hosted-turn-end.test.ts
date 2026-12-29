import { describe, expect, it } from "vitest";

import { reportsTurnEnds } from "@lervo/adapter-contract";

import { ClaudeHostedStreamDecoder } from "../src/index.js";

const encoder = new TextEncoder();
const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const RESET = Date.parse("2026-12-02T13:00:00.000Z");

function decoder() {
  const made = new ClaudeHostedStreamDecoder(() => NOW);
  return {
    made,
    write: (...values: unknown[]) =>
      made.output(encoder.encode(values.map((value) => `${JSON.stringify(value)}\n`).join(""))),
  };
}
const result = (fields: object = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  ...fields,
});
const limit = (status: string, resetsAt?: unknown) => ({
  type: "rate_limit_event",
  rate_limit_info: {
    status,
    rateLimitType: "five_hour",
    ...(resetsAt === undefined ? {} : { resetsAt }),
  },
});
const refused = { type: "assistant", error: "rate_limit", message: { content: [] } };

describe("how a Claude Code turn ended (ADR-0700)", () => {
  it("says nothing before a turn ends, and each end once", () => {
    const { made, write } = decoder();
    expect(reportsTurnEnds(made)).toBe(true);
    expect(made.takeTurnEnds()).toEqual([]);
    write(result(), result());
    expect(made.takeTurnEnds()).toEqual([{ kind: "normal" }, { kind: "normal" }]);
    expect(made.takeTurnEnds()).toEqual([]);
  });

  it("tells a turn a hook ended between two model calls from one that finished", () => {
    const { made, write } = decoder();
    write(result({ terminal_reason: "hook_stopped", stop_reason: "tool_use" }));
    write(result({ terminal_reason: "completed" }));
    write(result({ terminal_reason: "hook_stopped", is_error: true }));
    expect(made.takeTurnEnds()).toEqual([
      { kind: "hook_stopped" },
      { kind: "normal" },
      { kind: "failed" },
    ]);
  });

  it("tells the owner's stop from a failure", () => {
    const { made, write } = decoder();
    write(
      result({
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_streaming",
      }),
    );
    write(result({ terminal_reason: "aborted_tools" }));
    write(result({ subtype: "error_during_execution", is_error: true, terminal_reason: "error" }));
    expect(made.takeTurnEnds()).toEqual([
      { kind: "stopped" },
      { kind: "stopped" },
      { kind: "failed" },
    ]);
  });

  it("names the reset time of a usage limit the provider named", () => {
    const { made, write } = decoder();
    write(limit("rejected", RESET / 1000), refused, result({ is_error: true }));
    expect(made.takeTurnEnds()).toEqual([{ kind: "limited", until: "2026-12-02T13:00:00.000Z" }]);
  });

  it("names no time when the provider named none, or one that cannot be right", () => {
    for (const resetsAt of [
      undefined,
      "soon",
      NOW / 1000 - 60,
      NOW / 1000 + 40 * 86_400,
      Number.NaN,
    ]) {
      const { made, write } = decoder();
      write(limit("rejected", resetsAt), refused, result({ is_error: true }));
      expect(made.takeTurnEnds()).toEqual([{ kind: "limited", until: null }]);
    }
  });

  it("takes a limit the turn did not end on for no limit", () => {
    const { made, write } = decoder();
    write(limit("allowed_warning", RESET / 1000), result());
    write(limit("rejected", RESET / 1000), result());
    write(
      limit("rejected", RESET / 1000),
      refused,
      result({ terminal_reason: "aborted_streaming" }),
    );
    expect(made.takeTurnEnds()).toEqual([
      { kind: "normal" },
      { kind: "normal" },
      { kind: "stopped" },
    ]);
  });

  it("does not carry a limit into the next turn", () => {
    const { made, write } = decoder();
    write(limit("rejected", RESET / 1000), refused, result({ is_error: true }));
    write(result({ subtype: "error_during_execution", is_error: true }));
    expect(made.takeTurnEnds().map(({ kind }) => kind)).toEqual(["limited", "failed"]);
  });
});
