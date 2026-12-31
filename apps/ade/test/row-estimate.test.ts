import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { NONE_HELD } from "../src/features/conversation/model/held-words";
import { estimatedRowHeight } from "../src/features/conversation/view/conversation-list/row-estimate";

const base = { itemId: "i1", createdAtMs: 0, state: "complete" } as const;
const reply = (text: string): ConversationItem => ({ ...base, kind: "agent_message", text });
const none: ReadonlySet<string> = new Set();

describe("estimatedRowHeight", () => {
  it("counts a tool line as one closed line, far under a message", () => {
    const tool: ConversationItem = {
      ...base,
      kind: "tool_activity",
      tool: { name: "Read", status: "succeeded", calls: 1 },
    };
    expect(estimatedRowHeight(tool, none, NONE_HELD)).toBe(26);
    expect(estimatedRowHeight(tool, none, NONE_HELD)).toBeLessThan(
      estimatedRowHeight(reply("ok"), none, NONE_HELD),
    );
  });

  it("grows a message by each line its text wraps to, and by none for a blank line", () => {
    const one = estimatedRowHeight(reply("a".repeat(108)), none, NONE_HELD);
    const two = estimatedRowHeight(reply("a".repeat(109)), none, NONE_HELD);
    expect(two).toBeGreaterThan(one);
    expect(estimatedRowHeight(reply("a\n\nb"), none, NONE_HELD)).toBe(two);
  });

  it("counts Korean text two columns wide", () => {
    expect(estimatedRowHeight(reply("가".repeat(108)), none, NONE_HELD)).toBe(
      estimatedRowHeight(reply("a".repeat(216)), none, NONE_HELD),
    );
  });

  it("counts a row that shows nothing, or an over notice, as 0 px", () => {
    const notice = (itemId: string, code: string): ConversationItem => ({
      ...base,
      itemId,
      kind: "lervo_notice",
      code,
      parameters: {},
    });
    expect(estimatedRowHeight(notice("n1", "context_compacted"), none, NONE_HELD)).toBe(0);
    expect(estimatedRowHeight(notice("n2", "session_restarted"), new Set(["n2"]), NONE_HELD)).toBe(
      0,
    );
    expect(estimatedRowHeight(notice("n2", "session_restarted"), none, NONE_HELD)).toBeGreaterThan(
      0,
    );
  });

  it("counts the words after a held answer as their closed line (ADR-0985)", () => {
    const words = { ...reply("a".repeat(2_000)), itemId: "w1" };
    const held = {
      lines: new Map([["w1", 1]]),
      lineOf: new Map([["w1", "w1"]]),
      rows: new Map([["w1", "w1"]]),
    };
    expect(estimatedRowHeight(words, none, held)).toBe(42);
  });
});
