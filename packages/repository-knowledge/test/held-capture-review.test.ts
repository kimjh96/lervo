import { describe, expect, it } from "vitest";

import {
  coveredByReason,
  heldCaptureReviewInstruction,
  heldCaptureReviewRequest,
  parseHeldCaptureReviewResponse,
} from "../src/held-capture-review.js";

const held = [
  { id: 1, title: "Keep the ADE within its design system", statement: "Keep it so." },
  { id: 2, title: "Unsent mentions use the failed color", statement: "Use it." },
];
const rules = [
  { path: "AGENTS.md", excerpt: "# Instructions" },
  { path: "docs/instructions/generated/rule_8180771a54e835cb613c5e2e.md", excerpt: "# Craft" },
];

describe("held-capture review contract (ADR-0710)", () => {
  it("cites held items and rules by reference, never by identifier", () => {
    const plan = heldCaptureReviewRequest({ held, rules });
    expect(plan.request).toMatchObject({
      task: "held_capture_review",
      held: [
        { reference: "h1", untrustedTitle: held[0]!.title },
        { reference: "h2", untrustedTitle: held[1]!.title },
      ],
      rules: [{ reference: "r1" }, { reference: "r2" }],
    });
    expect(JSON.stringify(plan.request.responseContract)).not.toContain("rule_8180771a");
    // ADR-0702 decision 2 and meaning over matching, as the cross-check states them.
    expect(heldCaptureReviewInstruction).toContain(
      "one feature, screen, document, or piece of work",
    );
    expect(heldCaptureReviewInstruction).toContain("Never decide by keyword");
    expect(() => heldCaptureReviewRequest({ held: [], rules })).toThrow(RangeError);
  });

  it("maps each verdict back to its item and covering rule", () => {
    const plan = heldCaptureReviewRequest({ held, rules });
    expect(
      parseHeldCaptureReviewResponse(plan, {
        schemaVersion: 1,
        items: [
          { held: "h2", verdict: "work_decision", coveredBy: null },
          { held: "h1", verdict: "covered", coveredBy: "r2" },
        ],
      }),
    ).toEqual([
      { item: held[1], verdict: "work_decision" },
      { item: held[0], verdict: "covered", coveredBy: rules[1] },
    ]);
  });

  it.each([
    [
      "an item judged twice",
      [
        { held: "h1", verdict: "open", coveredBy: null },
        { held: "h1", verdict: "open", coveredBy: null },
      ],
    ],
    ["an item left out", [{ held: "h1", verdict: "open", coveredBy: null }]],
    [
      "covered without a rule",
      [
        { held: "h1", verdict: "covered", coveredBy: null },
        { held: "h2", verdict: "open", coveredBy: null },
      ],
    ],
    [
      "a rule named for an open item",
      [
        { held: "h1", verdict: "open", coveredBy: "r1" },
        { held: "h2", verdict: "open", coveredBy: null },
      ],
    ],
    [
      "an unknown verdict",
      [
        { held: "h1", verdict: "drop", coveredBy: null },
        { held: "h2", verdict: "open", coveredBy: null },
      ],
    ],
    [
      "an unknown reference",
      [
        { held: "h3", verdict: "open", coveredBy: null },
        { held: "h2", verdict: "open", coveredBy: null },
      ],
    ],
  ])("rejects %s, never guessing a verdict", (_name, items) => {
    const plan = heldCaptureReviewRequest({ held, rules });
    expect(() => parseHeldCaptureReviewResponse(plan, { schemaVersion: 1, items })).toThrow(
      TypeError,
    );
  });

  it("names an owner rule by its ID and any other source by its path", () => {
    expect(coveredByReason(rules[1]!)).toBe("covered_by:rule_8180771a54e835cb613c5e2e");
    expect(coveredByReason(rules[0]!)).toBe("covered_by:AGENTS.md");
  });
});
