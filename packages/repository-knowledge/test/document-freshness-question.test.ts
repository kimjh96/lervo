import { expect, it } from "vitest";

import {
  documentFreshnessQuestion,
  documentFreshnessQuestionAnswers,
} from "../src/document-freshness-assessment.js";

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
  expect(documentFreshnessQuestion({ suspicions, suspicionRaisedAt: at(1) })).toEqual(
    question(1, reason("a")),
  );
  expect(documentFreshnessQuestion({})).toBeUndefined();
});
