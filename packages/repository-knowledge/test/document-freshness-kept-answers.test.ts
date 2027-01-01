import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import { documentFreshnessDependencyDigest } from "../src/document-freshness-assessment.js";
import {
  provenFreshnessAnswer,
  readSettledFreshnessAnswers,
  settledFreshnessAnswers,
} from "../src/document-freshness-assessment-store.js";
import { canonicalJson, sha256 } from "../src/integrity.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A checkout whose file of answers holds `count` records that prove nothing. */
const checkoutKeeping = (count: number): Promise<string> =>
  checkoutWith(JSON.stringify({ schemaVersion: 1, records: Array(count).fill({}) }));

/** A checkout with `text` in the place of the file of answers. */
async function checkoutWith(text: string): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-kept-answers-"));
  roots.push(root);
  const path = resolve(
    resolveProjectPaths(root).knowledgeState,
    "document-freshness-assessments.json",
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return root;
}

it("reads as many answers as it writes, and says that it could not read more", async () => {
  expect(await readSettledFreshnessAnswers(await checkoutKeeping(4_096))).toEqual([]);
  expect(await readSettledFreshnessAnswers(await checkoutKeeping(4_097))).toBeNull();
});

it.each([
  ["cut off", '{"schemaVersion":1,"rec', "SyntaxError"],
  ["of another form", "null", "settled_answers_file_invalid"],
])("says why it could not read a file that is %s", async (_what, text, reason) => {
  await expect(settledFreshnessAnswers(await checkoutWith(text))).rejects.toMatchObject({
    code: "settled_answers_unreadable",
    reason,
  });
});

it("leaves out an answer that names the dependency digest of another one", async () => {
  const dependency = { schemaVersion: 1 as const, policyHash: sha256("policy"), objects: [] };
  const witness = {
    ...dependency,
    ...{ verificationContractHash: sha256("contract"), referenceDigest: sha256("references") },
    evidence: [],
  };
  const answer = (dependencyDigest: string) => ({
    ...{ schemaVersion: 1, documentPath: "docs/a.md", documentHash: sha256("a") },
    ...{ assessedRevision: "a".repeat(40), assessedAt: "2026-12-01T00:00:00.000Z" },
    ...{ dependency: witness, dependencyDigest, evidenceBundleHash: sha256("evidence") },
    ...{ reviewerIdentity: "reviewer", verificationContractHash: sha256("contract") },
    outcome: "verified_no_change",
  });
  const own = canonicalJson(answer(documentFreshnessDependencyDigest(witness)));
  const other = canonicalJson(answer(sha256("another dependency")));
  const proven = (text: string) =>
    provenFreshnessAnswer(
      {
        events: {
          get: () => ({
            type: "document.freshness.assessment.recorded",
            payload: { ...JSON.parse(text), receiptHash: sha256(text) },
          }),
        },
        artifacts: { get: () => Promise.resolve(new TextEncoder().encode(text)) },
      } as unknown as Parameters<typeof provenFreshnessAnswer>[0],
      sha256(text),
    );
  expect(await proven(own)).toMatchObject({ receiptHash: sha256(own) });
  expect(await proven(other)).toBeNull();
});
