import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { RecentWindows } from "../src/features/conversation/model/recent";
import type { ConversationWindow } from "../src/features/conversation/model/window";

const windowOf = (...items: ConversationItem[]): ConversationWindow => ({
  items,
  hasEarlier: false,
  hasLater: false,
});
const message = (text: string): ConversationItem => ({
  kind: "agent_message",
  itemId: "said",
  createdAtMs: 0,
  state: "completed",
  text,
});
/** A tool line whose output preview holds `characters`, in lines of the longest length allowed. */
const toolLine = (characters: number): ConversationItem => ({
  kind: "tool_activity",
  itemId: "ran",
  createdAtMs: 0,
  state: "completed",
  tool: {
    name: "Bash",
    status: "succeeded",
    calls: 1,
    detail: {
      preview: {
        format: "output",
        lines: Array.from({ length: characters / 200 }, () => "x".repeat(200)),
        omittedLines: 0,
        omittedAt: 0,
      },
    },
  },
});

const BUDGET = 20_000;

describe("RecentWindows", () => {
  it.each([
    ["a message's text", message("x".repeat(4_000))],
    // Forty windows of real agents counted 8 MB and held about 100 (pli_8321c313).
    ["a tool's output preview", toolLine(4_000)],
  ])("forgets the oldest window once %s fills the budget", (_, item) => {
    const recent = new RecentWindows(BUDGET);
    for (const session of ["first", "second", "third"]) recent.remember(session, windowOf(item));
    expect(recent.get("first")).toBeUndefined();
    expect(recent.get("second")).toBeDefined();
    expect(recent.get("third")).toBeDefined();
  });

  it("keeps no window whose tool output alone is over the budget", () => {
    const recent = new RecentWindows(BUDGET);
    recent.remember("small", windowOf(message("Done")));
    recent.remember("large", windowOf(toolLine(4_000), toolLine(4_000), toolLine(4_000)));
    expect(recent.get("large")).toBeUndefined();
    expect(recent.get("small")).toBeDefined();
  });

  it("counts a conversation remembered again once", () => {
    const recent = new RecentWindows(BUDGET);
    recent.remember("other", windowOf(message("Done")));
    for (let visit = 0; visit < 5; visit += 1) recent.remember("same", windowOf(toolLine(4_000)));
    expect(recent.get("other")).toBeDefined();
    expect(recent.get("same")).toBeDefined();
  });
});
