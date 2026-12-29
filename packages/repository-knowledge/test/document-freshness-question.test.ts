import { expect, it } from "vitest";

import type { DocumentFreshnessNamedObject } from "../src/document-freshness-contract.js";
import { documentFreshnessFinding } from "../src/document-freshness-finding.js";
import {
  suspicionChangedPaths,
  suspicionNamedPaths,
} from "../src/document-freshness-queued-findings.js";
import type { QueuedDocumentFreshnessSuspicion } from "../src/document-freshness-suspicion-queue.js";
import {
  documentFreshnessFindingAnswered,
  documentFreshnessQuestion,
  documentFreshnessQuestionAnswers,
} from "../src/document-freshness-assessment.js";

const findingDigest = `sha256:${"a".repeat(64)}`;
const witness = {
  schemaVersion: 1 as const,
  policyHash: findingDigest,
  verificationContractHash: findingDigest,
  referenceDigest: findingDigest,
  objects: [],
  evidence: [],
};
const at = (hour: number) => `2026-12-29T0${hour}:00:00.000Z`;
const reason = (name: string, kind = "path_changed", via: string | null = null) => ({
  reason: kind,
  target: `path:src/${name}.ts`,
  via,
});
const question = (hour: number, ...reasons: ReturnType<typeof reason>[]) => ({
  raisedAt: at(hour),
  reasons,
});

it("answers what was raised no later and for no other reason (ADR-1117)", () => {
  const asked = question(2, reason("a"), reason("b"));
  const answers = (raised: ReturnType<typeof question>) =>
    documentFreshnessQuestionAnswers(asked, raised);
  expect(answers(asked)).toBe(true);
  expect(answers(question(1, reason("b")))).toBe(true);
  expect(answers(question(3, reason("a")))).toBe(false);
  expect(answers(question(1, reason("a"), reason("c")))).toBe(false);
  expect(answers(question(1, reason("a", "path_removed")))).toBe(false);
  expect(answers(question(1, reason("a", "path_changed", "docs/x.md")))).toBe(false);
});

it("needs no answer to a reason that only informs, and none counts that names no question", () => {
  const informed = question(1, reason("a"), reason("c", "target_amended"));
  expect(documentFreshnessQuestionAnswers(question(1, reason("a")), informed)).toBe(true);
  expect(documentFreshnessQuestionAnswers(undefined, question(1, reason("a")))).toBe(false);
});

it("takes a finding's question from its suspicion, each reason once", () => {
  const suspicions = [
    { ...reason("a"), line: 1 },
    { ...reason("a"), line: 9 },
    { ...reason("c", "target_amended"), line: 2 },
  ];
  expect(
    documentFreshnessQuestion({ findingDigest, suspicions, suspicionRaisedAt: at(1) }),
  ).toEqual({ ...question(1, reason("a")), findingDigest });
  expect(documentFreshnessQuestion({ findingDigest })).toBeUndefined();
});

it("answers the very finding it was asked about, and no other", () => {
  const answer = (asked?: ReturnType<typeof question> & { findingDigest?: string }) => [
    { assessment: { dependency: { ...witness, ...(asked && { question: asked }) } } },
  ];
  const asked = question(1, reason("a"));
  const answered = (...given: Parameters<typeof answer>) =>
    documentFreshnessFindingAnswered({ findingDigest }, answer(...given));
  expect(answered({ ...asked, findingDigest })).toBe(true);
  expect(answered({ ...asked, findingDigest: `sha256:${"b".repeat(64)}` })).toBe(false);
  expect(answered(asked)).toBe(false);
  expect(answered()).toBe(false);
});

it("names what a reason is about when no path change carries it", () => {
  const queued = {
    document: {
      reasons: [
        reason("changed", "path_changed", "src/inside.ts"),
        reason("amending", "amended", "docs/header.md"),
        reason("linked", "linked_document_suspect"),
        reason("informed", "target_amended", "docs/informed.md"),
        { reason: "command_removed", target: "command:lervo x", via: "docs/cli.md" },
      ],
    },
  } as unknown as QueuedDocumentFreshnessSuspicion;
  expect(suspicionChangedPaths(queued)).toEqual(["src/changed.ts"]);
  expect(suspicionNamedPaths(queued)).toEqual([
    "docs/cli.md",
    "docs/header.md",
    "src/amending.ts",
    "src/linked.ts",
  ]);
  expect(suspicionNamedPaths(undefined)).toEqual([]);
});

it("is another finding when what a reason names holds other content", () => {
  const digest = (namedObjects: DocumentFreshnessNamedObject[]) =>
    documentFreshnessFinding({
      documentPath: "docs/one.md",
      documentHash: findingDigest,
      currentRevision: "a".repeat(40),
      suspicion: {
        baseRevision: "b".repeat(40),
        raisedAt: at(1),
        reasons: [{ ...reason("linked", "linked_document_suspect"), line: 3 }],
      },
      sources: ["document_suspect"],
      connectedPathChanges: [],
      references: [],
      namedObjects,
      publicationGroup: "canonical",
      supersededBy: null,
      detectedAt: at(2),
    }).findingDigest;
  const linked = { path: "docs/linked.md", objectHash: findingDigest };
  const other = { path: "docs/other.md", objectHash: null };
  expect(digest([linked, other])).toBe(digest([other, linked]));
  expect(digest([linked])).not.toBe(digest([{ ...linked, objectHash: null }]));
});
