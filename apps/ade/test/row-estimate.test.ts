import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { estimatedRowHeight } from "../src/features/conversation/view/row-estimate";

const base = { itemId: "i1", createdAtMs: 0, state: "complete" } as const;
const reply = (text: string): ConversationItem => ({ ...base, kind: "agent_message", text });
const message = (text: string): ConversationItem => ({ ...base, kind: "user_message", text });
const tool: ConversationItem = {
  ...base,
  kind: "tool_activity",
  tool: { name: "Read", status: "succeeded", calls: 1 },
};
const none: ReadonlySet<string> = new Set();
/** A row's estimate as the last of `items`. */
const last = (...items: ConversationItem[]) => estimatedRowHeight(items, items.length - 1, none);
/** How much taller a reply is than the one-line reply. */
const over = (text: string) => last(reply(text)) - last(reply("ok"));

const LINE = 24;
const GAP = 12;

describe("estimatedRowHeight", () => {
  it("counts the room above a row by what the row is and what it follows", () => {
    expect(last(tool)).toBe(14 + 22);
    expect(last(reply("a"), tool)).toBe(20 + 22);
    expect(last(tool, tool)).toBe(4 + 22);
    expect(last(reply("a"), message("a")) - last(message("a"))).toBe(28 - 14);
    expect(last(tool, message("a")) - last(message("a"))).toBeCloseTo(20 - 14);
  });

  it("grows a reply by each line its text wraps to, and by the room between paragraphs", () => {
    expect(over("a".repeat(110))).toBe(0);
    expect(over("a".repeat(111))).toBeCloseTo(LINE);
    expect(over("a\nb")).toBeCloseTo(LINE);
    expect(over("a\n\nb")).toBeCloseTo(LINE + GAP);
  });

  it("counts Korean text nearly two columns wide", () => {
    expect(over("가".repeat(57))).toBe(0);
    expect(over("가".repeat(58))).toBeCloseTo(LINE);
  });

  it("counts a code block by its own lines, unwrapped, and none for its fences", () => {
    const code = (lines: number) =>
      over(`\`\`\`ts\n${"a".repeat(300)}\n${"\n".repeat(lines)}\`\`\``);
    expect(code(10) - code(0)).toBeCloseTo(220);
    expect(code(0)).toBeCloseTo(24 + 22 - LINE);
    expect(over("~~~\n| a |\n- b\n~~~")).toBeCloseTo(24 + 2 * 22 - LINE);
  });

  it("counts a list's items closer together than paragraphs", () => {
    expect(over("- a\n- b\n3. c")).toBeCloseTo(2 * (LINE + 4));
    expect(over("text\n- a")).toBeCloseTo(LINE + GAP);
  });

  it("counts a table's rows, and none for the line under its header", () => {
    const row = 13 + 17;
    expect(over("| a | b |\n|---|:-:|\n| 1 | 2 |")).toBeCloseTo(2 * row - LINE);
  });

  it("does not count the marks that style text, or where a link goes", () => {
    expect(over(`**${"a".repeat(108)}** \`b`)).toBe(0);
    expect(over(`[${"a".repeat(100)}](https://example.com/a/long/path)`)).toBe(0);
  });

  it("keeps every line break of the owner's words, blank ones too", () => {
    expect(last(message("a\n\nb")) - last(message("a"))).toBeCloseTo(2 * 23);
  });

  it("counts a row that shows nothing, or an over notice, as 0 px", () => {
    const notice = (itemId: string, code: string): ConversationItem => ({
      ...base,
      itemId,
      kind: "lervo_notice",
      code,
      parameters: {},
    });
    expect(last(notice("n1", "context_compacted"))).toBe(0);
    const ended = [notice("n2", "session_restarted")];
    expect(estimatedRowHeight(ended, 0, new Set(["n2"]))).toBe(0);
    expect(estimatedRowHeight(ended, 0, none)).toBeGreaterThan(0);
    expect(estimatedRowHeight(ended, 1, none)).toBe(0);
  });
});
