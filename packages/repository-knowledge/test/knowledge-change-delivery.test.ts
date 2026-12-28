import { describe, expect, it } from "vitest";

import {
  composeKnowledgeChange,
  knowledgeMemoryChanges,
  knowledgeRuleChanges,
  knowledgeRuleProfile,
  sha256,
  type AgentMemoryEntry,
  type KnowledgeRuleProfile,
} from "../src/index.js";

const header = "Lervo knowledge v4 (sha256:abc).";
const pathRule = `rule_${"1".repeat(24)}`;
const gone = `rule_${"2".repeat(24)}`;
const unchanged = `rule_${"3".repeat(24)}`;

function profile(ruleId: string, title: string, body: string, paths = ""): KnowledgeRuleProfile {
  const text = `---\n${paths}lervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n---\n\n# ${title}\n\n${body}\n`;
  return knowledgeRuleProfile(ruleId, text, sha256(text))!;
}

const earlierPath = profile(pathRule, "CLI modules", "Keep modules small.", "paths: [apps/**]\n");
const nowPath = profile(
  pathRule,
  "CLI modules",
  "Split modules by responsibility.",
  "paths: [apps/**]\n",
);
const removed = profile(gone, "Old rule", "Do the old thing.");
const kept = profile(unchanged, "Kept rule", "Keep doing this.");
const delivered = {
  [pathRule]: earlierPath.contentHash,
  [gone]: removed.contentHash,
  [unchanged]: kept.contentHash,
};
const earlierTexts = new Map([
  [earlierPath.contentHash, earlierPath.text],
  [removed.contentHash, removed.text],
]);

describe("the change a session has not acknowledged (delivery, Next tool call after a change)", () => {
  it("finds the received rules whose text changed or that no longer apply", () => {
    const retired = { ...kept, state: "retired" as const };
    expect(
      knowledgeRuleChanges([nowPath, retired], { delivered }).map((change) => [
        change.ruleId,
        change.kind,
      ]),
    ).toEqual([
      [pathRule, "changed"],
      [gone, "removed"],
      [unchanged, "removed"],
    ]);
  });

  it("tells a session holding a rule which of its sentences a later rule replaced, once", () => {
    const partly = {
      ...kept,
      replacedParts: [{ by: gone, sentences: ["Keep doing this."], checkRef: "sha256:c" }],
    };
    const held = { [unchanged]: kept.contentHash };
    const changes = knowledgeRuleChanges([partly], { delivered: held });
    expect(changes).toMatchObject([
      { ruleId: unchanged, kind: "changed", earlierHash: kept.contentHash },
    ]);
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "held", action: "commit" },
      changes,
      earlierTexts: new Map([[kept.contentHash, kept.text]]),
      touchedPaths: [],
      delivered: held,
      characterLimit: 2000,
    });
    const now = told.text.slice(told.text.indexOf("Now:"));
    expect(now).toMatch(new RegExp(`${gone}[\\s\\S]*Keep doing this\\.`, "u"));
    expect(knowledgeRuleChanges([partly], { delivered: told.delivered })).toEqual([]);
    // Taken back, the rule is told again, and its earlier text is still found by its hash.
    expect(knowledgeRuleChanges([kept], { delivered: told.delivered })).toMatchObject([
      { ruleId: unchanged, kind: "changed", earlierHash: kept.contentHash },
    ]);
  });

  it("names a rule that could not be read with the text it last received, never as removed", () => {
    const changes = knowledgeRuleChanges([kept], { delivered }, [pathRule, unchanged, "rule_x"]);
    expect(changes.map((change) => [change.ruleId, change.kind])).toEqual([
      [pathRule, "unreadable"],
      [gone, "removed"],
      [unchanged, "unreadable"],
    ]);
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "held", action: "commit" },
      changes,
      earlierTexts,
      touchedPaths: [],
      delivered,
      characterLimit: 2000,
      unreadableRuleIds: [pathRule, unchanged, "rule_x"],
    });
    expect(told.text).toContain(
      `Owner rule ${pathRule} could not be read; its last received text still applies:\n${earlierPath.text.trim()}`,
    );
    expect(told.text).toContain(`Owner rule ${unchanged} could not be read`);
    expect(told.text).toContain("(the earlier text is not available on this host)");
    expect(told.text).toContain(
      "not received in this session, so whether they changed is unknown: rule_x.",
    );
    // What the session received still applies, so it stays received; only the removal is dropped.
    expect(told.delivered).toEqual({
      [pathRule]: earlierPath.contentHash,
      [unchanged]: kept.contentHash,
    });
    expect(told.shownRuleIds).toEqual([gone]);
  });

  it("tells a tool call the earlier and current text, the touched paths, and that it already ran", () => {
    const changes = knowledgeRuleChanges([nowPath, kept], { delivered });
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "tool_call", heldUntilAcknowledged: true },
      changes,
      earlierTexts,
      touchedPaths: ["apps/b.ts", "docs/x.md", "apps/b.ts"],
      delivered,
      characterLimit: 1500,
    });
    expect(told.text.startsWith(header)).toBe(true);
    expect(told.text).toContain("already ran on the earlier rules");
    expect(told.text).toContain(`Owner rule ${pathRule} changed. Before:`);
    expect(told.text).toContain("Keep modules small.");
    expect(told.text).toContain("Split modules by responsibility.");
    expect(told.text).toContain(`Owner rule ${gone} no longer applies. It said:`);
    expect(told.text).toContain("Do the old thing.");
    // Only the paths a changed rule's scope covers; the removed rule has none, so it covers all.
    expect(told.text).toContain("candidates to check, not findings: apps/b.ts, docs/x.md.");
    expect(told.text).toContain("`lervo knowledge ack --version 4");
    expect(told.shownRuleIds).toEqual([pathRule, gone]);
    expect(told.delivered).toEqual({
      [pathRule]: nowPath.contentHash,
      [unchanged]: kept.contentHash,
    });
  });

  it("lists only the touched paths in a changed rule's scope", () => {
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "held", action: "commit" },
      changes: knowledgeRuleChanges([nowPath, removed, kept], {
        delivered: { [pathRule]: earlierPath.contentHash },
      }),
      earlierTexts,
      touchedPaths: ["apps/b.ts", "docs/x.md"],
      delivered: { [pathRule]: earlierPath.contentHash },
      characterLimit: 1500,
    });
    expect(told.text).toContain("Held: this session has not acknowledged");
    expect(told.text).toContain("The commit did not run.");
    expect(told.text).toContain("not findings: apps/b.ts.");
  });

  it("names a change that does not fit and keeps it for the next delivery", () => {
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "tool_call", heldUntilAcknowledged: true },
      changes: knowledgeRuleChanges([nowPath, kept], { delivered }),
      earlierTexts,
      touchedPaths: [],
      delivered,
      characterLimit: 800,
    });
    expect(told.text.length).toBeLessThanOrEqual(800);
    expect(told.omittedRuleIds.length).toBeGreaterThan(0);
    expect(told.text).toContain("Also changed, not shown for space");
    for (const ruleId of told.omittedRuleIds)
      expect(told.delivered[ruleId]).toBe(delivered[ruleId]);
  });

  it("says when the earlier text is gone, and asks no acknowledgement of a session never held", () => {
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "tool_call", heldUntilAcknowledged: false },
      changes: knowledgeRuleChanges([nowPath], {
        delivered: { [pathRule]: earlierPath.contentHash },
      }),
      earlierTexts: new Map(),
      touchedPaths: [],
      delivered: { [pathRule]: earlierPath.contentHash },
      characterLimit: 1500,
    });
    expect(told.text).toContain("(the earlier text is not available on this host)");
    expect(told.text).not.toContain("lervo knowledge ack");
  });
});

describe("memory the session received is told as memory (pli_9e2eeb98)", () => {
  const memory = `memory_${"a".repeat(24)}`;
  const closed = `memory_${"b".repeat(24)}`;
  const reverted = `memory_${"c".repeat(24)}`;
  const entry = (subject: string, fields: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry => ({
    schemaVersion: 1,
    agentId: `agt_${"d".repeat(24)}`,
    workspaceId: null,
    subject,
    kind: "result",
    text: `${subject} is done.`,
    scope: { paths: [], actions: [] },
    source: { origin: "observed", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-03T10:00:00.000Z",
    ...fields,
  });
  const withMemory = {
    ...delivered,
    [memory]: `sha256:${"1".repeat(64)}`,
    [closed]: `subject:sha256:${"2".repeat(64)}`,
    [reverted]: `sha256:${"3".repeat(64)}`,
  };
  const current = new Map([
    [memory, entry("plan/kept")],
    [
      reverted,
      entry("plan/parser", {
        dormant: {
          reason: "reverted",
          revertCommit: "f".repeat(40),
          revertedCommits: ["e".repeat(40)],
          at: "2026-12-03T11:00:00.000Z",
        },
      }),
    ],
  ]);
  const earlier = (hash: string) =>
    hash === `sha256:${"2".repeat(64)}`
      ? entry("plan/closed-work", {
          anchors: [{ kind: "plan_item", itemId: `pli_${"9".repeat(24)}` }],
        })
      : null;

  it("never counts a memory item as an owner rule that no longer applies", () => {
    expect(
      knowledgeRuleChanges([nowPath, kept], { delivered: withMemory }).map(
        (change) => change.ruleId,
      ),
    ).toEqual([pathRule, gone]);
  });

  it("names memory that stopped by its subject and why, and drops it from the set once told", () => {
    const changes = knowledgeMemoryChanges({ delivered: withMemory, current, earlier });
    expect(changes).toEqual([
      {
        itemId: closed,
        subject: "plan/closed-work",
        why: `it is no longer in the store; it was about record pli_${"9".repeat(24)}`,
      },
      {
        itemId: reverted,
        subject: "plan/parser",
        why: `a revert (${"f".repeat(9)}) undid the commit it rests on`,
      },
    ]);
    const told = composeKnowledgeChange({
      header,
      version: 4,
      occasion: { kind: "tool_call", heldUntilAcknowledged: true },
      changes: knowledgeRuleChanges([nowPath, kept], { delivered: withMemory }),
      earlierTexts,
      touchedPaths: [],
      delivered: withMemory,
      characterLimit: 4000,
      memoryChanges: changes,
    });
    expect(told.text).toContain(
      `Your memory "plan/closed-work" (${closed}) is no longer delivered`,
    );
    expect(told.text).not.toContain(`Owner rule ${closed}`);
    expect(told.text).not.toContain(`Owner rule ${memory}`);
    expect(told.delivered).not.toHaveProperty(closed);
    expect(told.delivered).not.toHaveProperty(reverted);
    expect(told.delivered).toHaveProperty(memory);
  });
});
