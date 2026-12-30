import { expect, it } from "vitest";

import type { DocumentFreshnessNamedObject } from "../src/document-freshness-contract.js";
import { documentFreshnessFinding } from "../src/document-freshness-finding.js";
import {
  suspicionChangedPaths,
  suspicionNamedPaths,
} from "../src/document-freshness-queued-findings.js";
import type { QueuedDocumentFreshnessSuspicion } from "../src/document-freshness-suspicion-queue.js";
import {
  carriedFreshnessQuestions,
  documentFreshnessFindingAnswered,
  documentFreshnessQuestion,
  documentFreshnessQuestionAnswers,
  type DocumentFreshnessQuestion,
} from "../src/document-freshness-assessment.js";

const findingDigest = `sha256:${"a".repeat(64)}`;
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
  const asked = question(1, reason("a"));
  const answered = (...given: DocumentFreshnessQuestion[]) =>
    documentFreshnessFindingAnswered({ findingDigest }, given);
  expect(answered({ ...asked, findingDigest })).toBe(true);
  expect(answered({ ...asked, findingDigest: `sha256:${"b".repeat(64)}` })).toBe(false);
  expect(answered(asked)).toBe(false);
  expect(answered()).toBe(false);
  expect(answered(asked, { ...asked, findingDigest })).toBe(true);
});

it("carries the earlier questions, and of one the new answer covers only its finding (ADR-1125)", () => {
  const digest = (name: string) => `sha256:${name.repeat(64)}`;
  const a = { ...question(1, reason("a")), findingDigest: digest("1") };
  const b = { ...question(2, reason("b")), findingDigest: digest("2") };
  const both = { ...question(3, reason("a"), reason("c")), findingDigest: digest("3") };
  const carried = carriedFreshnessQuestions(both, [a, b]);
  expect(carried).toEqual([b, { ...a, reasons: [] }]);
  // Recorded again later, only the very finding is closed, not every question about its reason.
  expect(documentFreshnessFindingAnswered(a, carried)).toBe(true);
  expect(
    carried.some((item) => documentFreshnessQuestionAnswers(item, question(4, reason("a")))),
  ).toBe(false);
  expect(carriedFreshnessQuestions(both, [both])).toEqual([]);
  expect(carriedFreshnessQuestions(both, [question(1, reason("a"))])).toEqual([]);
  expect(carriedFreshnessQuestions(undefined, [a])).toEqual([a]);
});

it("bounds what it carries, and lets the oldest go", () => {
  const many = Array.from({ length: 70 }, (_, index) => ({
    raisedAt: new Date(Date.parse(at(1)) + index).toISOString(),
    reasons: [reason(`n${index}`)],
  }));
  expect(carriedFreshnessQuestions(undefined, many)).toEqual(many.slice(6).reverse());
  const wide = [3, 2, 1].map((hour) =>
    question(hour, ...Array.from({ length: 100 }, (_, index) => reason(`w${hour}-${index}`))),
  );
  expect(carriedFreshnessQuestions(undefined, wide)).toEqual(wide.slice(0, 2));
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
