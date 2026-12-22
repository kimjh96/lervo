// ADR-0890: what the requester's call says of the owner rules a review judged.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  OWNER_RULE_POINT_RESULTS_DIRECTORY,
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readReviewRules, reviewRuleWords } from "../src/work-review-rule-words.js";

const given = { commit: "abc123", at: "2026-12-08T02:00:00.000Z" };
const entry = (over: Partial<OwnerRulePointResult>): OwnerRulePointResult => ({
  at: given.at,
  ruleId: "rule_a",
  point: "review",
  outcome: "kept",
  check: "",
  provider: "claude",
  sessionDigest: "sha256:s",
  agentId: "agt_orin",
  subject: "work:pli_review@abc123",
  ...over,
});

let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-review-words-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("the owner rules a shown verdict judged", () => {
  it("reads back only this verdict's review results, from the day it was given", async () => {
    const own = [entry({ evidence: "a.ts:3" }), entry({ ruleId: "rule_b", outcome: "untouched" })];
    for (const each of [
      ...own,
      entry({ subject: "work:pli_review@other" }),
      entry({ subject: "work:pli_else@abc123" }),
      entry({ point: "ci" }),
      entry({ at: "2026-12-09T02:00:00.000Z" }),
    ])
      await recordOwnerRulePointResult(root, each);
    expect(await readReviewRules(root, "pli_review", given)).toEqual({ results: own, skipped: 0 });
  });

  it("says a day whose file does not read is unknown", async () => {
    expect(await readReviewRules(root, "pli_review", given)).toEqual({ results: [], skipped: 0 });
    const file = resolve(root, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-08.jsonl");
    await mkdir(file, { recursive: true });
    expect(reviewRuleWords(await readReviewRules(root, "pli_review", given))).toBe(
      "owner rules judged: unknown, the day's record did not read",
    );
    expect(reviewRuleWords(undefined)).toBe(
      "owner rules judged: unknown, this process does not read them",
    );
  });

  it("shows the line each kept or broken rule rests on, and why a rule is not known", () => {
    const results = [
      entry({ evidence: "a.ts:3" }),
      entry({ ruleId: "rule_b" }),
      entry({ ruleId: "rule_c", outcome: "violated", evidence: "b.ts:9" }),
      entry({ ruleId: "rule_d", outcome: "violated" }),
      entry({ ruleId: "rule_e", outcome: "untouched" }),
      entry({ ruleId: "rule_f", outcome: "unknown", reason: "no window here" }),
      entry({ ruleId: "rule_g", evidence: "a.ts:3" }),
    ];
    expect(reviewRuleWords({ results, skipped: 0 })).toBe(
      "owner rules judged: 3 kept (rule_a, rule_g at a.ts:3; rule_b without a line), 2 violated (rule_c at b.ts:9; rule_d without a line), 1 not touched, 1 not known (rule_f: no window here)",
    );
    expect(reviewRuleWords({ results: [], skipped: 0 })).toBe("owner rules judged: none recorded");
    expect(reviewRuleWords({ results: [], skipped: 2 })).toBe(
      "owner rules judged: none recorded; 2 lines of that day's record did not read",
    );
  });
});
