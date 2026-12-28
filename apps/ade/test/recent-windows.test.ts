import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { RecentWindows } from "../src/features/conversation/model/recent";
import {
  applyDelta,
  type ConversationWindow,
  MAX_WINDOW_ITEMS,
} from "../src/features/conversation/model/window";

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
/** A tool line whose output preview holds `text`. */
const toolLine = (text: string): ConversationItem => ({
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
        lines: [text],
        omittedLines: 0,
        omittedAt: 0,
      },
    },
  },
});

/** Two of these texts fit the budget, and three do not. */
const TEXT = "x".repeat(4_000);
const BUDGET = 5 * TEXT.length;

describe("RecentWindows", () => {
  it.each([
    ["a message's text", message(TEXT)],
    // Forty windows of real agents counted 8 MB and held about 100 (pli_8321c313).
    ["a tool's output preview", toolLine(TEXT)],
  ])("forgets the oldest window once %s fills the budget", (_, item) => {
    const recent = new RecentWindows(BUDGET);
    for (const session of ["first", "second", "third"]) recent.remember(session, windowOf(item));
    expect(recent.get("first")).toBeUndefined();
    expect(recent.get("second")).toBeDefined();
    expect(recent.get("third")).toBeDefined();
  });

  it("counts a conversation that closed again as recent", () => {
    const recent = new RecentWindows(BUDGET);
    for (const session of ["first", "second", "first", "third"])
      recent.remember(session, windowOf(message(TEXT)));
    expect(recent.get("second")).toBeUndefined();
    expect(recent.get("first")).toBeDefined();
    expect(recent.get("third")).toBeDefined();
  });

  it("keeps no window whose tool output alone is over the budget", () => {
    const recent = new RecentWindows(BUDGET);
    recent.remember("small", windowOf(message("Done")));
    recent.remember("large", windowOf(toolLine(TEXT), toolLine(TEXT), toolLine(TEXT)));
    expect(recent.get("large")).toBeUndefined();
    expect(recent.get("small")).toBeDefined();
  });

  it("counts the text a reply had grown to when it closed", () => {
    const recent = new RecentWindows(BUDGET);
    const begun = message("");
    recent.remember("grown", applyDelta(windowOf(begun), begun.itemId, TEXT.repeat(3)));
    expect(recent.get("grown")).toBeUndefined();
  });

  it("counts what items cost besides their text", () => {
    const recent = new RecentWindows(BUDGET);
    const lines = Array.from({ length: BUDGET / 100 }, () => message(""));
    recent.remember("many short lines", windowOf(...lines));
    expect(recent.get("many short lines")).toBeUndefined();
  });

  it("keeps the last of a few long conversations by default, not all of them", () => {
    const recent = new RecentWindows();
    const long = windowOf(...Array.from({ length: MAX_WINDOW_ITEMS }, () => message(TEXT)));
    for (const session of ["first", "second", "third", "fourth"]) recent.remember(session, long);
    expect(recent.get("first")).toBeUndefined();
    expect(recent.get("fourth")).toBeDefined();
  });

  it("counts a conversation remembered again once", () => {
    const recent = new RecentWindows(BUDGET);
    recent.remember("other", windowOf(message("Done")));
    for (let visit = 0; visit < 5; visit += 1) recent.remember("same", windowOf(toolLine(TEXT)));
    expect(recent.get("other")).toBeDefined();
    expect(recent.get("same")).toBeDefined();
  });
});
