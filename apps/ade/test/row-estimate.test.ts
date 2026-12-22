import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  FULL_LIST_PX,
  listWidth,
  rowEstimate,
} from "../src/features/conversation/view/row-estimate";

const base = { itemId: "i1", createdAtMs: 0, state: "complete" } as const;
const reply = (text: string): ConversationItem => ({ ...base, kind: "agent_message", text });
const message = (text: string): ConversationItem => ({ ...base, kind: "user_message", text });
const tool: ConversationItem = {
  ...base,
  kind: "tool_activity",
  tool: { name: "Read", status: "succeeded", calls: 1 },
};
const none: ReadonlySet<string> = new Set();
/** Every character 10 px wide, so a line of the full list holds 72. */
const estimate = rowEstimate((text) => text.length * 10);
/** A row's estimate as the last of `items`. */
const last = (...items: ConversationItem[]) =>
  estimate(items, items.length - 1, none, FULL_LIST_PX);
/** How much taller a reply is than the one-line reply. */
const over = (text: string) => last(reply(text)) - last(reply("ok"));

const LINE = 24;
const GAP = 12;

describe("rowEstimate", () => {
  it("counts the room above a row by what the row is and what it follows", () => {
    expect(last(tool)).toBe(14 + 22);
    expect(last(reply("a"), tool)).toBe(20 + 22);
    expect(last(tool, tool)).toBe(4 + 22);
    expect(last(reply("a"), message("a")) - last(message("a"))).toBe(28 - 14);
    expect(last(tool, message("a")) - last(message("a"))).toBeCloseTo(20 - 14);
  });

  it("grows a reply by each line its text wraps to, and by the room between paragraphs", () => {
    expect(over("a".repeat(72))).toBe(0);
    expect(over("a".repeat(73))).toBeCloseTo(LINE);
    expect(over("a\nb")).toBeCloseTo(LINE);
    expect(over("a\n\nb")).toBeCloseTo(LINE + GAP);
  });

  it("wraps again at another width", () => {
    const item = reply("aaaa ".repeat(14));
    expect(estimate([item], 0, none, 720)).toBe(14 + LINE);
    expect(estimate([item], 0, none, 400)).toBe(14 + 2 * LINE);
    expect(estimate([item], 0, none, 720)).toBe(14 + LINE);
  });

  it("measures an item's text once for a width", () => {
    const asked: string[] = [];
    const counting = rowEstimate((text) => asked.push(text));
    const items = [reply("a b")];
    counting(items, 0, none, 720);
    const once = asked.length;
    counting(items, 0, none, 720);
    expect(asked).toHaveLength(once);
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
    // A list inside an item starts right under it, and is indented once more.
    expect(over("- a\n  - b\n  - c\n- d")).toBe(3 * LINE + 2 * 4);
    expect(over(`- ${"a".repeat(70)}`)).toBe(0);
    expect(over(`- a\n  - ${"a".repeat(70)}`)).toBe(2 * LINE);
  });

  it("counts a table's rows, and none for the line under its header", () => {
    const row = 13 + 17;
    expect(over("| a | b |\n|---|:-:|\n| 1 | 2 |")).toBeCloseTo(2 * row - LINE);
    // The long column takes what the short one leaves, and wraps there.
    expect(over(`| a | b |\n|---|---|\n| 1 | ${"b ".repeat(50)}|`)).toBe(2 * row + 17 - LINE);
  });

  it("does not count the marks that style text, or where a link goes", () => {
    // Inline code alone keeps room of its own beside its text.
    expect(over(`**${"a".repeat(70)}** \`b\``)).toBe(LINE);
    expect(over(`**${"a".repeat(70)}** b`)).toBe(0);
    expect(over(`[${"a".repeat(72)}](https://example.com/a/long/path)`)).toBe(0);
  });

  it("keeps every line break of the owner's words, blank ones too", () => {
    expect(last(message("a\n\nb")) - last(message("a"))).toBeCloseTo(2 * 23);
  });

  it("gives the owner's words the bubble's full share of the list, its side room outside it", () => {
    const tallerThanOneLine = (characters: number) =>
      last(message("a".repeat(characters))) - last(message("a"));
    // 80% of 720 px is 576 px.
    expect(tallerThanOneLine(57)).toBe(0);
    expect(tallerThanOneLine(58)).toBe(23);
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
    expect(estimate(ended, 0, new Set(["n2"]), FULL_LIST_PX)).toBe(0);
    expect(estimate(ended, 0, none, FULL_LIST_PX)).toBeGreaterThan(0);
    expect(estimate(ended, 1, none, FULL_LIST_PX)).toBe(0);
  });
});

describe("listWidth", () => {
  it("keeps room on each side until the list has its full width", () => {
    expect(listWidth(700)).toBe(636);
    expect(listWidth(1200)).toBe(FULL_LIST_PX);
  });
});
