import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { rowRoom } from "../src/features/conversation/view/row-marks";

const NONE: ReadonlySet<string> = new Set();
const message = (
  itemId: string,
  kind: "agent_message" | "user_message" = "agent_message",
): ConversationItem => ({
  kind,
  itemId,
  createdAtMs: 0,
  state: "complete",
  text: "Done.",
});

describe("rowRoom", () => {
  const items = [message("ask", "user_message"), message("reply"), message("next")];

  it("stays the same while an item lands elsewhere", () => {
    const before = rowRoom(items, 2, NONE, NONE);
    expect(rowRoom([message("first"), ...items, message("last")], 3, NONE, NONE)).toBe(before);
  });

  it("changes when the row comes to name its speaker", () => {
    const before = rowRoom(items, 2, NONE, NONE);
    expect(rowRoom(items, 2, NONE, new Set(["next"]))).not.toBe(before);
    expect(rowRoom(items, 2, NONE, new Set(["reply"]))).toBe(before);
  });

  it("changes when another kind of item lands just before the row", () => {
    const before = rowRoom(items, 2, NONE, NONE);
    const landed = [...items.slice(0, 2), message("aside", "user_message"), ...items.slice(2)];
    expect(rowRoom(landed, 3, NONE, NONE)).not.toBe(before);
  });
});
