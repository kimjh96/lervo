import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { itemsOver } from "../src/features/conversation/model/items-over";
import { appendLive } from "../src/features/conversation/model/live-append";
import { roomView } from "../src/features/conversation/model/room";
import type { ConversationWindow } from "../src/features/conversation/model/window";
import { rowMarks } from "../src/features/conversation/view/row-marks";
import { firstSettledRow } from "../src/features/conversation/view/shown-rows";

const item = (at: number, content: Partial<ConversationItem>): ConversationItem =>
  ({ itemId: `i${at}`, createdAtMs: at, state: "complete", ...content }) as ConversationItem;
const says = (at: number) => item(at, { kind: "agent_message", text: `Read ${at}.` });
const reads = (at: number) =>
  item(at, { kind: "tool_activity", tool: { name: "Read", status: "succeeded", calls: 1 } });
const asks = (at: number) => item(at, { kind: "user_message", text: `Look at ${at}.` });
const notes = (at: number, code: string) =>
  item(at, { kind: "lervo_notice", code, parameters: {} });

const window = (items: ConversationItem[], hasEarlier = true): ConversationWindow => ({
  items,
  hasEarlier,
  hasLater: false,
});
const startOf = (shown: ConversationWindow) =>
  firstSettledRow(shown, itemsOver(shown.items, new Set()));

describe("firstSettledRow", () => {
  it("shows every item once no history comes before them", () => {
    expect(startOf(window([says(1), asks(2)], false))).toBe(0);
  });

  it("starts after the first item that shows and has a speaker", () => {
    expect(startOf(window([reads(1), says(2), asks(3)]))).toBe(1);
    expect(startOf(window([notes(1, "turn_ended"), says(2), reads(3)]))).toBe(2);
  });

  it("shows what a window of notices alone holds, but its first", () => {
    const notices = [notes(1, "turn_ended"), notes(2, "turns_waiting"), notes(3, "turn_ended")];
    expect(startOf(window(notices))).toBe(1);
  });

  it("starts after the next message when a later copy repeats the first", () => {
    const again = item(4, { kind: "agent_message", text: "Read 1." });
    expect(startOf(window([says(1), says(2), reads(3)]))).toBe(1);
    expect(startOf(window([says(1), says(2), reads(3), again]))).toBe(2);
  });

  it("shows what follows the first notice when only the last item has a speaker", () => {
    const items = [notes(1, "turns_waiting"), notes(2, "work_inactive"), says(3)];
    expect(startOf(window(items))).toBe(1);
  });

  // The list started from the sent message, so every row before it left (pli_bca061c1).
  it("starts where it did when a message arrives in a window of agents' work alone", () => {
    const before = window([reads(1), reads(2), says(3)]);
    const after = appendLive(before, new Set(), [asks(4)]).window;
    expect(after.items).toHaveLength(4);
    expect(startOf(after)).toBe(startOf(before));
  });

  it("shows no row that the page before the window changes, wherever that page ends", () => {
    const lead = [
      asks(10),
      reads(20),
      notes(30, "context_compacted"),
      reads(40),
      says(50),
      notes(60, "turn_ended"),
      notes(70, "turns_waiting"),
      says(80),
      notes(90, "turns_waiting_over"),
      asks(100),
      reads(110),
      says(120),
    ];
    const member = {
      agentId: "agt_member",
      sessionId: "ses_member",
      window: window([says(45), reads(55), notes(65, "turn_ended"), says(85), reads(115)], false),
    };
    const rowsOf = (from: number, members: (typeof member)[]) => {
      const view = roomView(window(lead.slice(from), from > 0), "agt_lead", members);
      const { items } = view.window;
      const over = itemsOver(items, new Set());
      return items
        .map((shown, at) => {
          const marks = rowMarks(items, at, over);
          return [shown.itemId, { marks, speaks: view.changes.has(shown.itemId) }] as const;
        })
        .slice(startOf(view.window));
    };
    for (const members of [[], [member]]) {
      const whole = new Map(rowsOf(0, members));
      for (let from = 1; from < lead.length - 1; from += 1)
        for (const [itemId, row] of rowsOf(from, members))
          expect([from, itemId, row]).toEqual([from, itemId, whole.get(itemId)]);
    }
  });
});
