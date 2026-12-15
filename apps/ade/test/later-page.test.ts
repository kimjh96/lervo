import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  applyAppended,
  applyLatest,
  applyPage,
  MAX_WINDOW_ITEMS,
  type ConversationWindow,
} from "../src/features/conversation/model/window";
import { nextPageEnd, type PageEnd } from "../src/features/conversation/view/later-page";

function said(position: number): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state: "completed",
    text: "",
  };
}

function turnEnded(position: number): ConversationItem {
  return {
    kind: "lervo_notice",
    itemId: `n${String(position)}`,
    createdAtMs: position,
    state: "complete",
    code: "turn_ended",
    parameters: {},
  };
}

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, offset) => said(from + offset));

const seenAt = (window: ConversationWindow): PageEnd => ({
  last: window.items.at(-1)?.itemId,
  page: undefined,
});

describe("the page that last moved the window's end", () => {
  it("stays when live items, the turn's own end among them, join at the live end", () => {
    const live: ConversationWindow = { items: range(0, 10), hasEarlier: false, hasLater: false };
    const seen = seenAt(live);
    const replied = applyAppended(live, [said(10)]);
    const ended = applyAppended(replied, [turnEnded(11)]);
    const afterReply = nextPageEnd(seen, replied);
    const afterEnd = nextPageEnd(afterReply, ended);
    expect(afterReply.page).toBeUndefined();
    expect(afterEnd.page).toBeUndefined();
    expect(afterEnd.last).toBe("n11");
  });

  it("changes with each later page, the last one that reaches the live end included", () => {
    const reading: ConversationWindow = { items: range(0, 100), hasEarlier: false, hasLater: true };
    const seen = seenAt(reading);
    const middle = applyPage(
      reading,
      { items: range(100, 100), hasEarlier: true, hasLater: true },
      "after",
    );
    const atMiddle = nextPageEnd(seen, middle);
    expect(atMiddle.page).toBe("a199");
    const end = applyPage(
      middle,
      { items: range(200, 50), hasEarlier: true, hasLater: false },
      "after",
    );
    const atEnd = nextPageEnd(atMiddle, end);
    expect(atEnd.page).toBe("a249");
    const live = applyAppended(end, [turnEnded(250)]);
    expect(nextPageEnd(atEnd, live).page).toBe("a249");
  });

  it("changes when an earlier page trims the end of a full window at the live end", () => {
    const full: ConversationWindow = {
      items: [...range(100, MAX_WINDOW_ITEMS - 1), turnEnded(100 + MAX_WINDOW_ITEMS)],
      hasEarlier: true,
      hasLater: false,
    };
    const seen = seenAt(full);
    const earlier = applyPage(
      full,
      { items: range(0, 100), hasEarlier: false, hasLater: true },
      "before",
    );
    expect(earlier.hasLater).toBe(true);
    const moved = nextPageEnd(seen, earlier);
    expect(moved.page).toBe(earlier.items.at(-1)?.itemId);
    expect(moved.page).not.toBe(seen.last);
  });

  it("changes when a reconnect brings the end of a window at the live end", () => {
    const live: ConversationWindow = { items: range(0, 10), hasEarlier: false, hasLater: false };
    const seen = seenAt(live);
    const restored = applyLatest(live, {
      items: [...range(5, 6), turnEnded(11)],
      hasEarlier: true,
      hasLater: false,
    });
    expect(restored.items.at(-1)?.itemId).toBe("n11");
    expect(restored.hasLater).toBe(false);
    expect(nextPageEnd(seen, restored).page).toBe("n11");
  });

  it("keeps its state object when nothing at the end changed", () => {
    const live: ConversationWindow = { items: range(0, 10), hasEarlier: false, hasLater: false };
    const seen = seenAt(live);
    expect(nextPageEnd(seen, { ...live, items: [...live.items] })).toBe(seen);
  });
});
