import { describe, expect, it } from "vitest";

import { MAXIMUM_CONVERSATION_ANCESTORS } from "@lervo/session-host-contract";

import { conversationAncestors } from "../src/conversation-ancestry.js";

describe("the conversations above a sub-conversation (ADR-0666)", () => {
  const parents = new Map([
    ["wsp_child", "wsp_closed"],
    ["wsp_closed", "wsp_root"],
  ]);
  const parentOf = (id: string) => parents.get(id);

  it("walks every kept parent, nearest first, closed ones included", () => {
    expect(conversationAncestors("wsp_child", "wsp_closed", parentOf)).toEqual([
      "wsp_closed",
      "wsp_root",
    ]);
    expect(conversationAncestors("wsp_root", undefined, parentOf)).toEqual([]);
  });

  it("stops at a cycle and at the list's bound", () => {
    const cycle = new Map([
      ["wsp_a", "wsp_b"],
      ["wsp_b", "wsp_a"],
    ]);
    expect(conversationAncestors("wsp_a", "wsp_b", (id) => cycle.get(id))).toEqual(["wsp_b"]);
    const chain = (id: string) => `${id}x`;
    expect(conversationAncestors("wsp_", "wsp_x", chain)).toHaveLength(
      MAXIMUM_CONVERSATION_ANCESTORS,
    );
  });
});
