import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { RuleComparison } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MAXIMUM_PRIVATE_RECORD_BYTES } from "../src/instruction-capture-private-file.js";
import {
  ruleSourceCheck,
  withRuleCheck,
  type RuleCheckOccasion,
  type RuleSourceCheck,
} from "../src/instruction-capture-rule-check.js";
import { keepRestatedOwnerWords } from "../src/instruction-capture-rule-restated.js";
import {
  readRuleSource,
  recordCorrectedRuleSource,
  recordRuleSource,
  writeRuleSourceCitations,
  type RuleSource,
  type RuleSourceTurn,
} from "../src/instruction-capture-rule-source.js";

// ADR-0959: how the check judged a rule stays beside the owner's words, within the record's bound.

const ruleId = `rule_${"a".repeat(24)}`;
const correctedId = `rule_${"b".repeat(24)}`;
const now = new Date("2026-12-20T10:00:00.000Z");
const later = new Date("2026-12-21T10:00:00.000Z");
const rule = { statement: "Every change gets a review.", exceptions: [] };

let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-rule-check-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const compared = (words: string): RuleComparison => ({
  status: "compared",
  pairs: [{ words: { text: words, source: "owner_words" }, ruleText: words, judgment: "same" }],
  unverifiedPairs: 0,
  uncomparedRuleText: [],
});
const checked = (occasion: RuleCheckOccasion, words = "Every change gets a review.", at = now) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: ["faithful"], comparison: compared(words) },
    at,
  );
const said = (turn: string, saidAt: Date): RuleSourceTurn => ({
  turn,
  precedingAgentTurn: null,
  via: "app",
  messageId: `msg_${saidAt.getTime()}`,
  saidAt: saidAt.toISOString(),
});
const store = (check: RuleSourceCheck, turn = "Every change gets a review.") =>
  recordRuleSource(root, { ruleId, ...rule, turns: [said(turn, now)], quotes: [], check, now });
const again = (check: RuleSourceCheck, turn = "Review all of it.") =>
  keepRestatedOwnerWords(root, {
    ruleId,
    ...rule,
    turns: [said(turn, later)],
    quotes: [],
    check,
    now: later,
  });
const source = async (id = ruleId): Promise<RuleSource> => (await readRuleSource(root, id))!;
const tooLarge = { status: "unknown", reason: "comparison_too_large" };

describe("how the check judged a rule, kept in its private source (ADR-0959)", () => {
  it("says a verdict without a comparison compared nothing known", () => {
    expect(ruleSourceCheck("registered", { verdict: "agree", reasonIds: [] }, now)).toEqual({
      occasion: "registered",
      checkedAt: now.toISOString(),
      verdict: "agree",
      reasonIds: [],
      comparison: { status: "unknown", reason: "comparison_missing" },
    });
  });

  it("keeps the newest check of each occasion", () => {
    const first = checked("registered");
    const older = checked("stated_again", "Review it.");
    const newer = checked("stated_again", "Review all of it.", later);
    expect(withRuleCheck(undefined, first)).toEqual([first]);
    expect(withRuleCheck([first, older], newer)).toEqual([first, newer]);
  });

  it("keeps the first check beside those of a later statement and of changed sections", async () => {
    await store(checked("registered"));
    await again(checked("stated_again", "Review all of it.", later));
    await writeRuleSourceCitations(root, await source(), [], {
      check: checked("sections_changed", "Reviews", later),
    });
    // A judgment that failed says nothing about the rule, so it takes no check away.
    await writeRuleSourceCitations(root, await source(), [], { failedAt: later.toISOString() });
    expect((await source()).checks?.map(({ occasion }) => occasion)).toEqual([
      "registered",
      "stated_again",
      "sections_changed",
    ]);
  });

  it("gives a corrected rule its own check, not that of the rule it corrects", async () => {
    await store(checked("registered"));
    const check = checked("registered", "Every change", later);
    await recordCorrectedRuleSource(root, {
      ruleId: correctedId,
      ...rule,
      corrected: await source(),
      citedSections: [],
      check,
      now: later,
    });
    expect((await source(correctedId)).checks).toEqual([check]);
  });

  it("gives up the oldest comparison, never the owner's words, when the record is too large", async () => {
    // A pair holds its text twice, so either comparison fits beside the words and both do not.
    const long = "w".repeat(28 * 1024);
    const part = "c".repeat(20 * 1024);
    await store(checked("registered", part), long);
    expect((await source()).checks).toEqual([
      { ...checked("registered", part), comparison: tooLarge },
    ]);
    expect((await source()).ownerWords.join("")).toContain(long);

    await rm(root, { recursive: true, force: true });
    root = await mkdtemp(resolve(tmpdir(), "lervo-rule-check-"));
    await store(checked("registered", part));
    const newest = checked("stated_again", part.slice(0, 10 * 1024), later);
    await again(newest, long);
    expect((await source()).checks).toEqual([
      { ...checked("registered", part), comparison: tooLarge },
      newest,
    ]);
    expect((await source()).ownerWords).toContain(long);
  });

  it("reads a source kept before checks were, and leaves what was compared then unknown", async () => {
    await store(checked("registered"));
    const path = resolve(
      root,
      `.lervo/state/knowledge/instruction-capture/rule-sources/${ruleId}.json`,
    );
    const { checks, ...before } = JSON.parse(await readFile(path, "utf8")) as RuleSource;
    expect(checks).toHaveLength(1);
    await writeFile(path, JSON.stringify(before));
    expect(await source()).toEqual(before);
    await again(checked("stated_again"));
    expect((await source()).checks).toEqual([checked("stated_again")]);
  });

  it("keeps the bound that a record is read back within", async () => {
    await store(checked("registered", "c".repeat(MAXIMUM_PRIVATE_RECORD_BYTES)));
    expect((await source()).checks?.[0]?.comparison).toEqual(tooLarge);
  });
});
