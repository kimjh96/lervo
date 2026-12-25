import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MAXIMUM_PRIVATE_RECORD_BYTES } from "../src/instruction-capture-private-file.js";
import {
  keepRestatedOwnerWords,
  restatedOwnerWords,
} from "../src/instruction-capture-rule-restated.js";
import {
  forgetRuleSource,
  newestSaidAt,
  readRuleSource,
  recordCorrectedRuleSource,
  recordRuleSource,
  rulesSaidLater,
  updateRuleSource,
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
const again = (turns: RuleSourceTurn[], quotes: string[] = [], check = agreed("stated_again")) =>
  keepRestatedOwnerWords(root, {
    ruleId,
    ...rule,
    turns,
    quotes,
    check,
    now: new Date(THIRD),
  });
const correct = async (corrected: RuleSource) =>
  recordCorrectedRuleSource(root, {
    ruleId,
    ...rule,
    corrected,
    citedSections: [section],
    check: agreed("registered"),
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

  it.each([
    ["a message it holds", said("Once more.", THIRD)],
    ["an older message", said("Between.", "2026-11-05T10:00:00.000Z")],
    ["a message of no known time", said("Some day.", null)],
  ])("adds no words for %s, and keeps how the check judged it", async (_name, turn) => {
    await first();
    await again([said("Once more.", SECOND)]);
    const { checks: _checks, ...before } = await source();
    const check = ruleSourceCheck(
      "stated_again",
      { verdict: "agree", reasonIds: ["judged_again"] },
      new Date(THIRD),
    );
    await again([turn], [], check);
    expect(await source()).toEqual({ ...before, checks: [agreed("registered"), check] });
  });

  it("keeps the check of the same words for a rule stored before checks were kept", async () => {
    await first();
    const { checks: _checks, ...before } = await source();
    await updateRuleSource(root, ruleId, () => before);
    await again([said("Review it. Every change gets a review.", FIRST, "first")]);
    expect(await source()).toEqual({ ...before, checks: [agreed("stated_again")] });
  });

  it("keeps the words readable when they leave no room for a check", async () => {
    await first();
    const { checks: _checks, ...stored } = await source();
    const size = (words: string): number =>
      Buffer.byteLength(`${JSON.stringify({ ...stored, ownerWords: [words] })}\n`);
    const full = { ...stored, ownerWords: ["x".repeat(MAXIMUM_PRIVATE_RECORD_BYTES - size(""))] };
    await updateRuleSource(root, ruleId, () => full);
    await again([said("Review it. Every change gets a review.", FIRST, "first")]);
    expect(await source()).toEqual(full);
  });

  it.each([
    [
      "a section that no longer agrees",
      (full: RuleSource) => {
        const diverged = { contentHash: "sha256:two", at: THIRD, reasonIds: ["contradicts"] };
        return writeRuleSourceCitations(root, full, [{ ...section, diverged }]);
      },
    ],
    [
      "a judgment that failed",
      (full: RuleSource) => writeRuleSourceCitations(root, full, [section], { failedAt: THIRD }),
    ],
  ])("keeps the owner's words when they leave no room for %s", async (_name, judge) => {
    await first();
    const { checks: _checks, ...stored } = await source();
    const bytes = (words: string): number =>
      Buffer.byteLength(`${JSON.stringify({ ...stored, ownerWords: [words] })}\n`);
    const full = { ...stored, ownerWords: ["x".repeat(MAXIMUM_PRIVATE_RECORD_BYTES - bytes(""))] };
    await updateRuleSource(root, ruleId, () => full);
    await judge(full);
    expect(await source()).toEqual(full);
    await again([said("Once more.", SECOND)]);
    expect((await source()).ownerWords[0]).toBe(full.ownerWords[0]);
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

describe("two writers of one rule source at once", () => {
  // Several rounds, because one overlap can happen to finish in the order that loses nothing.
  const ROUNDS = 20;
  const newer = () => again([said("Once more.", SECOND)]);
  const both = [agreed("registered"), agreed("stated_again")];

  it.each([
    ["the same words again", () => again([said("Review it.", FIRST, "first")])],
    ["older words", () => again([said("Between.", "2026-11-05T10:00:00.000Z")])],
    ["the rule's registration", () => first()],
    [
      "its sections judged again",
      async () => writeRuleSourceCitations(root, await source(), [section]),
    ],
  ])("keeps the newest words and both checks beside %s", async (_name, other) => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await forgetRuleSource(root, ruleId);
      await first();
      await Promise.all(round % 2 === 0 ? [newer(), other()] : [other(), newer()]);
      const after = await source();
      expect(newestSaidAt(after.messages)).toBe(SECOND);
      expect(after.ownerWords).toContain("Once more.");
      expect(after.citedSections).toEqual([section]);
      expect(after.checks).toEqual(expect.arrayContaining(both));
      expect(after.checks).toHaveLength(2);
    }
  });

  it("keeps later words written before the registration, with the sections it compared", async () => {
    await newer();
    await first();
    const after = await source();
    expect(after).toMatchObject({ ownerWords: ["Once more."], citedSections: [section] });
    expect(after.checks).toEqual(expect.arrayContaining(both));
  });

  it("keeps words of a known time when a registration of no known time comes after them", async () => {
    await first();
    await newer();
    const before = await source();
    await first(null);
    expect(await source()).toEqual({ ...before, checks: expect.arrayContaining(both) });
    expect(await rulesSaidLater(root, [ruleId], FIRST)).toEqual([ruleId]);
  });

  it("keeps the checks of both when neither time is known", async () => {
    await again([said("Review it. Every change gets a review.", null, "first")]);
    await first(null);
    expect((await source()).checks).toEqual(expect.arrayContaining(both));
  });

  it("keeps later words written before a corrected rule's source", async () => {
    await first();
    const corrected = await source();
    await forgetRuleSource(root, ruleId);
    await newer();
    await correct(corrected);
    expect(newestSaidAt((await source()).messages)).toBe(SECOND);
  });

  it("keeps the check of the same words written before the registration", async () => {
    await again([said("Review it. Every change gets a review.", FIRST, "first")]);
    await first();
    expect((await source()).checks).toEqual(expect.arrayContaining(both));
  });

  it("does not bring back the source of a rule retired while its sections were judged", async () => {
    await first();
    const judged = await source();
    await forgetRuleSource(root, ruleId);
    await writeRuleSourceCitations(root, judged, [section]);
    expect(await readRuleSource(root, ruleId)).toBeNull();
  });
});
