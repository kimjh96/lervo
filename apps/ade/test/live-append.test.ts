import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { appendLive } from "../src/features/conversation/model/live-append";
import { FIRST_MESSAGE_ID } from "../src/features/conversation/model/stand-in";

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
