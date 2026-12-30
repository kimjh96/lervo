// ADR-1134: when a smaller question takes the place of one given up in the same cycle.
import {
  documentFreshnessPolicy,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPolicy,
  type PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { freshnessRecoveryKey } from "../src/freshness-finding-work.js";
import { narrowerFreshnessQuestions } from "../src/freshness-narrower-question.js";

const policy = documentFreshnessPolicy({} as never) as DocumentFreshnessPolicy;
const question = (digest: string) =>
  ({
    documentPath: "docs/one.md",
    documentHash: "sha256:document",
    findingDigest: digest,
    connectedPathChanges: [digest],
    references: [],
  }) as unknown as DocumentFreshnessFindingV1;
const entry = (finding: DocumentFreshnessFindingV1) =>
  ({ finding }) as unknown as PrioritizedDocumentFreshnessFinding;
const givenUp = (finding: DocumentFreshnessFindingV1) => ({
  [freshnessRecoveryKey({ finding }, policy)]: {
    ...{ attempts: 1, receiptHash: "sha256:receipt", nextCursor: null },
    reason: "freshness_evidence_incomplete",
  },
});

/** What takes the place of the whole question, `later` milliseconds after the first one was. */
function setup(input: { later?: number; stopped?: boolean; admits?: boolean } = {}) {
  let at = 0;
  const [whole, smaller] = [question("sha256:whole"), question("sha256:smaller")];
  const questions = narrowerFreshnessQuestions({
    observation: {
      findings: [whole],
      narrower: async (_, isGivenUp) => (isGivenUp(whole) === null ? whole : smaller),
    },
    policy,
    now: () => new Date(at),
    signal: input.stopped === true ? AbortSignal.abort() : new AbortController().signal,
    prioritize: async (finding) => entry(finding),
    admits: () => input.admits ?? true,
  });
  const next = async () => {
    await questions.after(entry(whole), {});
    at = input.later ?? 0;
    return questions.after(entry(whole), givenUp(whole));
  };
  return { questions, next, whole, smaller };
}

it("asks the smaller question in the place of the one given up", async () => {
  const { questions, next, whole, smaller } = setup();
  expect((await next())?.finding).toBe(smaller);
  expect(questions.asked([entry(whole)]).map(({ finding }) => finding)).toEqual([smaller]);
  expect(questions.findings()).toEqual([smaller]);
  expect([...questions.passed]).toEqual([freshnessRecoveryKey({ finding: whole }, policy)]);
});

it("goes on for at most 20 seconds a document", async () => {
  expect(await setup({ later: 19_999 }).next()).not.toBeNull();
  expect(await setup({ later: 20_000 }).next()).toBeNull();
});

it("asks nothing once the cycle is told to stop, or when admission refuses", async () => {
  expect(await setup({ stopped: true }).next()).toBeNull();
  expect(await setup({ admits: false }).next()).toBeNull();
});

it("asks nothing when the smaller question was given up as well", async () => {
  const { questions, whole, smaller } = setup();
  const recovery = { ...givenUp(whole), ...givenUp(smaller) };
  expect(await questions.after(entry(whole), recovery)).toBeNull();
});
