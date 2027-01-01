import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { withheldAgentMemory } from "../src/agent-memory-withheld.js";

const HELD = {
  ruleIds: ["rule_1"],
  ruleSetDigest: `sha256:${"1".repeat(64)}`,
  checkedAt: "2027-01-01T00:00:00.000Z",
};

/** One version of an item, told from the others by its text and whether it carries a hold. */
const version = (itemId: string, text: string, held = false) => ({
  itemId,
  entry: { text, heldAgainstCanon: held ? HELD : null } as AgentMemoryEntry,
});

it("withholds every version of an item whose current entry is held", () => {
  const before = version("one", "the first text");
  const current = version("one", "the text canon holds", true);
  const other = version("two", "the first text");
  const withheld = withheldAgentMemory([before, current, other], [current, other]);
  expect([before, current, other].map(withheld)).toEqual([true, true, false]);
});

it("withholds an older held text, and its copies, once the item has a newer one", () => {
  const written = version("one", "the old text");
  const held = version("one", "the old text", true);
  const current = version("one", "the new text");
  const other = version("two", "the old text");
  const withheld = withheldAgentMemory([written, held, current, other], [current, other]);
  expect([written, held, current, other].map(withheld)).toEqual([true, true, false, false]);
});

it("gives a text again once the item's current entry holds it unheld", () => {
  const held = version("one", "the text", true);
  const released = version("one", "the text");
  const withheld = withheldAgentMemory([held, released], [released]);
  expect([held, released].map(withheld)).toEqual([false, false]);
});
