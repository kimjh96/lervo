import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readRuleSource, recordRuleSource } from "../src/instruction-capture-rule-source.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;

describe("who said each sentence of a rule", () => {
  // Only words sent in the app are the owner's (ADR-0700). A request a person confirmed at a
  // terminal may be an agent's text they pasted, so it is named apart.
  it("names a request confirmed at a terminal apart from the owner's words", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-source-"));
    roots.push(root);
    await recordRuleSource(root, {
      ruleId,
      statement: "Never push on Fridays. Tell the team first.",
      exceptions: [],
      turns: [
        {
          turn: "Never push on Fridays.",
          precedingAgentTurn: null,
          messageId: null,
          saidAt: "2026-12-02T10:00:00.000Z",
          sawReply: false,
        },
      ],
      quotes: [],
      now: new Date("2026-12-02T10:00:00.000Z"),
    });
    expect((await readRuleSource(root, ruleId))?.sentences).toEqual([
      { text: "Never push on Fridays", label: "confirmed_at_terminal", message: 0 },
      { text: "Tell the team first", label: "checked_wording", message: null },
    ]);
  });
});
