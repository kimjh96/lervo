import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { estimatedRowHeight } from "../src/features/conversation/view/row-estimate";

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
    expect(estimatedRowHeight(tool, none)).toBe(26);
    expect(estimatedRowHeight(tool, none)).toBeLessThan(estimatedRowHeight(reply("ok"), none));
  });

  it("grows a message by each line its text wraps to, and by none for a blank line", () => {
    const one = estimatedRowHeight(reply("a".repeat(108)), none);
    const two = estimatedRowHeight(reply("a".repeat(109)), none);
    expect(two).toBeGreaterThan(one);
    expect(estimatedRowHeight(reply("a\n\nb"), none)).toBe(two);
  });

  it("counts Korean text two columns wide", () => {
    expect(estimatedRowHeight(reply("가".repeat(108)), none)).toBe(
      estimatedRowHeight(reply("a".repeat(216)), none),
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
    expect(estimatedRowHeight(notice("n1", "context_compacted"), none)).toBe(0);
    expect(estimatedRowHeight(notice("n2", "session_restarted"), new Set(["n2"]))).toBe(0);
    expect(estimatedRowHeight(notice("n2", "session_restarted"), none)).toBeGreaterThan(0);
  });
});
