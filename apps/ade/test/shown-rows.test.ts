import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { firstWholeTurn } from "../src/features/conversation/view/shown-rows";

const message = (
  itemId: string,
  kind: "agent_message" | "user_message" = "agent_message",
): ConversationItem => ({ kind, itemId, createdAtMs: 0, state: "complete", text: "Done." });

describe("firstWholeTurn", () => {
  const items = [message("tail"), message("ask", "user_message"), message("reply")];

  it("starts a window with earlier history at its first whole turn", () => {
    expect(firstWholeTurn({ items, hasEarlier: true })).toBe(1);
  });

  it("starts a window that opens with a message at the next one, whose turn it holds whole", () => {
    const whole = [message("first", "user_message"), ...items];
    expect(firstWholeTurn({ items: whole, hasEarlier: true })).toBe(2);
  });

  it("shows every item once no history comes before them", () => {
    expect(firstWholeTurn({ items, hasEarlier: false })).toBe(0);
  });

  it("keeps one item as context when the window lies inside a turn", () => {
    const inside = [message("one"), message("two"), message("three")];
    expect(firstWholeTurn({ items: inside, hasEarlier: true })).toBe(1);
  });
});
