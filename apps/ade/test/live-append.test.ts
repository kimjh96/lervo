import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { appendLive, growLive } from "../src/features/conversation/model/live-append";
import { FIRST_MESSAGE_ID } from "../src/features/conversation/model/stand-in";
import { settled } from "../src/features/conversation/model/window";

const said = (itemId: string, text: string): ConversationItem => ({
  kind: "user_message",
  itemId,
  createdAtMs: 1,
  text,
});

describe("appending live items", () => {
  it("replaces the stand-in with the session's copy in place, so only new items arrive", () => {
    const window = {
      items: [said(FIRST_MESSAGE_ID, "Start")],
      hasEarlier: false,
      hasLater: false,
    };
    const next = appendLive(window, new Set(), [said("i1", "Start"), said("i2", "Next")]);
    expect(next.window.items.map((item) => item.itemId)).toEqual(["i1", "i2"]);
    expect([...next.arrived]).toEqual(["i2"]);
    expect(next.added).toEqual(["i2"]);
  });

  it("keeps an item it knows from arriving again, and forgets arrivals the window let go", () => {
    const window = { items: [said("i1", "Earlier")], hasEarlier: false, hasLater: false };
    const next = appendLive(window, new Set(["gone", "i1"]), [said("i1", "Earlier")]);
    expect([...next.arrived]).toEqual(["i1"]);
    expect(next.added).toEqual([]);
  });
});

describe("a reply that begins without words", () => {
  const reply = (text: string, state: "streaming" | "complete" = "streaming") =>
    ({ kind: "agent_message", itemId: "i2", createdAtMs: 2, state, text }) as const;
  const start = { items: [said("i1", "Earlier")], hasEarlier: false, hasLater: false };
  const begun = appendLive(start, new Set(), [reply("")]);

  it("does not arrive before its words, and arrives once with the first of them", () => {
    expect(begun.window.items).toHaveLength(2);
    expect(begun.added).toEqual([]);
    const blank = growLive(begun.window, begun.arrived, new Map([["i2", "\n"]]), true);
    expect(blank.added).toEqual([]);
    const first = growLive(blank.window, blank.arrived, new Map([["i2", "Rea"]]), true);
    expect(first.added).toEqual(["i2"]);
    expect([...first.arrived]).toEqual(["i2"]);
    expect(first.window.items[1]).toMatchObject({ text: "\nRea" });
    const more = growLive(first.window, first.arrived, new Map([["i2", "ding"]]), true);
    expect(more.added).toEqual([]);
    expect(more.arrived).toBe(first.arrived);
    expect(settled(more.window).items[1]).toMatchObject({ text: "\nReading" });
  });

  it("arrives with the whole reply when no words streamed", () => {
    const whole = appendLive(begun.window, begun.arrived, [reply("Reading", "complete")]);
    expect(whole.added).toEqual(["i2"]);
    const again = appendLive(whole.window, new Set(), [reply("Reading", "complete")]);
    expect(again.added).toEqual([]);
  });

  it("does not arrive while nobody watches", () => {
    const first = growLive(begun.window, begun.arrived, new Map([["i2", "Rea"]]), false);
    expect(first.window.items[1]).toMatchObject({ text: "Rea" });
    expect(first.added).toEqual([]);
    expect(first.arrived).toBe(begun.arrived);
  });
});
