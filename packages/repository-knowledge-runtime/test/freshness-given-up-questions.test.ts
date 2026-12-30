// ADR-1125: which questions the kept recoveries say were given up, and how many a cycle gave up.
import { describe, expect, it } from "vitest";

import {
  documentFreshnessPolicy,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import { evidenceGivenUpSince } from "../src/freshness-evidence-recovery.js";
import { freshnessRecoveryKey } from "../src/freshness-finding-work.js";
import { givenUpFreshnessQuestions } from "../src/freshness-given-up-questions.js";

const policy = documentFreshnessPolicy({} as never) as DocumentFreshnessPolicy;
const finding = { findingDigest: "sha256:one", documentHash: "sha256:two" };
const asked = finding as unknown as DocumentFreshnessFindingV1;
const key = freshnessRecoveryKey({ finding: asked }, policy);
const recovery = {
  attempts: 1,
  receiptHash: "sha256:receipt",
  nextCursor: null,
  reason: "freshness_evidence_incomplete",
};

describe("what the kept recoveries say of a question", () => {
  it.each([
    ["is not given up while nothing was read", {}, null],
    [
      "is not given up while a page of its evidence is left",
      { [key]: { ...recovery, nextCursor: "after:src/a.ts" } },
      null,
    ],
    ["is given up at no known path without a gap", { [key]: recovery }, []],
    [
      "is given up at the paths its gaps name",
      {
        [key]: {
          ...recovery,
          gaps: [
            { reason: "changed_path_not_readable", path: "src/a.ts" },
            { reason: "too_many_changed_paths", path: null },
          ],
        },
      },
      ["src/a.ts"],
    ],
  ])("%s", (_, evidenceRecovery, paths) => {
    const { givenUp, passed } = givenUpFreshnessQuestions({ evidenceRecovery } as never, policy);
    expect(givenUp(asked)).toEqual(paths);
    expect([...passed]).toEqual(paths === null ? [] : [key]);
  });
});

it("counts what a cycle read to its end, and not what an earlier one did", () => {
  const paging = { ...recovery, nextCursor: "after:src/a.ts" };
  expect(evidenceGivenUpSince(undefined, { one: recovery, two: paging })).toBe(1);
  expect(evidenceGivenUpSince({ one: recovery }, { one: recovery })).toBe(0);
  expect(evidenceGivenUpSince({ one: recovery }, { one: { ...recovery, attempts: 2 } })).toBe(1);
});
