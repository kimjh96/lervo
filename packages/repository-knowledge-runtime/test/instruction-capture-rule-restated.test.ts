import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  keepRestatedOwnerWords,
  restatedOwnerWords,
} from "../src/instruction-capture-rule-restated.js";
import {
  newestSaidAt,
  readRuleSource,
  recordCorrectedRuleSource,
  recordRuleSource,
  rulesSaidLater,
  writeRuleSourceCitations,
  type RuleSource,
  type RuleSourceTurn,
} from "../src/instruction-capture-rule-source.js";
import { ruleSourceCheck, type RuleCheckOccasion } from "../src/instruction-capture-rule-check.js";

const agreed = (occasion: RuleCheckOccasion) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: [] },
    new Date("2026-12-01T00:00:00.000Z"),
  );

// ADR-0938: a rule the owner states again while it is in force is dated by the newest statement,
// and keeps the words it came from beside it.

const ruleId = `rule_${"a".repeat(24)}`;
const correctedId = `rule_${"b".repeat(24)}`;
const FIRST = "2026-11-01T10:00:00.000Z";
const SECOND = "2026-11-10T10:00:00.000Z";
const THIRD = "2026-11-20T10:00:00.000Z";
const section = { path: "docs/policy.md", heading: "Reviews", contentHash: "sha256:one" };
const rule = { statement: "Every change gets a review.", exceptions: [] };

let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-rule-restated-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const said = (turn: string, saidAt: string | null, name = turn): RuleSourceTurn => ({
  turn,
  precedingAgentTurn: null,
  via: "app",
  messageId: `msg_${name}`,
  saidAt,
});
const first = (saidAt: string | null = FIRST) =>
  recordRuleSource(root, {
    ruleId,
    ...rule,
    turns: [said("Review it. Every change gets a review.", saidAt, "first")],
    // Two quotes of one message: the words are not as many as the messages.
    quotes: ["Review it.", "Every change gets a review."],
    citedSections: [section],
    check: agreed("registered"),
    now: new Date(FIRST),
  });
const again = (turns: RuleSourceTurn[], quotes: string[] = []) =>
  keepRestatedOwnerWords(root, {
    ruleId,
    ...rule,
    turns,
    quotes,
    check: agreed("stated_again"),
    now: new Date(THIRD),
  });
const source = async (): Promise<RuleSource> => (await readRuleSource(root, ruleId))!;

describe("a rule the owner states again while it is in force", () => {
  it("takes the newest time and words, and keeps the words it came from", async () => {
    await first();
    const before = await source();
    await again([said("Hello there. Review all of it.", SECOND, "second")], ["Review all of it."]);
    const after = await source();
    expect(after).toEqual({
      ...before,
      messages: [
        ...before.messages,
        { via: "app", messageId: "msg_second", saidAt: SECOND, statedAgain: "beside" },
      ],
      ownerWords: ["Review it.", "Every change gets a review.", "Review all of it."],
      checks: [agreed("registered"), agreed("stated_again")],
    });
    expect(restatedOwnerWords(before)).toBeNull();
    expect(restatedOwnerWords(after)).toEqual(["Review all of it."]);
    expect(await rulesSaidLater(root, [ruleId], FIRST)).toEqual([ruleId]);
  });

  it("keeps only the newest statement beside the first words", async () => {
    await first();
    await again([said("Once more.", SECOND)]);
    await again([said("And again.", THIRD, "b"), said("Review.", "2026-11-19T10:00:00.000Z", "a")]);
    expect((await source()).ownerWords).toEqual([
      "Review it.",
      "Every change gets a review.",
      "Review.",
      "And again.",
    ]);
    expect(newestSaidAt((await source()).messages)).toBe(THIRD);
  });

  it("adds nothing for a message it holds, an older one, or one of no known time", async () => {
    await first();
    await again([said("Once more.", SECOND)]);
    const before = await source();
    await again([said("Once more.", THIRD)]);
    await again([said("Between.", "2026-11-05T10:00:00.000Z")]);
    await again([said("Some day.", null)]);
    expect(await source()).toEqual(before);
  });

  it("dates words of no known time by the statement since", async () => {
    await first(null);
    expect(newestSaidAt((await source()).messages)).toBeNull();
    await again([said("Once more.", SECOND)]);
    expect(newestSaidAt((await source()).messages)).toBe(SECOND);
  });

  it("gives a rule with no source on this Mac the words that state it", async () => {
    await again([said("Every change gets a review.", SECOND)]);
    expect(await source()).toMatchObject({
      messages: [{ saidAt: SECOND }],
      sentences: [{ label: "owner_words", message: 0 }],
    });
    expect(restatedOwnerWords(await source())).toBeNull();
  });

  it("keeps the time alone when the words would make the record unreadable", async () => {
    await first();
    await again([said("Review. ".repeat(10_000), SECOND, "long")]);
    expect(restatedOwnerWords(await source())).toEqual([""]);
    expect(newestSaidAt((await source()).messages)).toBe(SECOND);
  });

  it("never drops words a corrected rule was written from", async () => {
    await first();
    await again([said("Review all of it.", SECOND)]);
    await recordCorrectedRuleSource(root, {
      ruleId: correctedId,
      ...rule,
      corrected: await source(),
      citedSections: [],
      check: agreed("registered"),
      now: new Date(THIRD),
    });
    const corrected = (await readRuleSource(root, correctedId))!;
    expect(restatedOwnerWords(corrected)).toEqual(["Review all of it."]);
    await keepRestatedOwnerWords(root, {
      ruleId: correctedId,
      ...rule,
      turns: [said("And again.", THIRD)],
      quotes: [],
      check: agreed("stated_again"),
      now: new Date(THIRD),
    });
    const after = (await readRuleSource(root, correctedId))!;
    expect(after.ownerWords).toEqual([...corrected.ownerWords, "And again."]);
    expect(restatedOwnerWords(after)).toEqual(["And again."]);
  });

  it("keeps words added while the rule's sections were judged", async () => {
    await first();
    const judged = await source();
    await again([said("Once more.", SECOND)]);
    await writeRuleSourceCitations(root, judged, [{ ...section, contentHash: "sha256:two" }]);
    expect(await source()).toMatchObject({
      ownerWords: ["Review it.", "Every change gets a review.", "Once more."],
      citedSections: [{ contentHash: "sha256:two" }],
    });
  });
});
