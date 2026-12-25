import { expect, it } from "vitest";

import type { OwnerReasoningContext } from "../src/supervision-reasoning-context.js";
import { assertProviderTurnAsksNoHashCopy } from "@lervo/schemas";

import { ownerReasoningTurn } from "../src/supervision-reasoning-instructions.js";
import { ownerReasoningPromptContext } from "../src/supervision-reasoning-prompt.js";

it("sends the model live assignments and no retired notes while the artifact keeps every fact", () => {
  const workstream = {
    workstreamId: "wks_x",
    nextActions: ["Continue."],
    notes: Array.from({ length: 12 }, (_, index) => `note ${index}`),
    droppedNoteCount: 3,
  };
  const context = {
    schemaVersion: 1,
    kind: "work.owner_reasoning.context",
    basisHash: "sha256:x",
    facts: {
      workstream,
      assignments: [
        {
          assignmentId: "asn_a",
          status: "cancelled",
          failureCode: null,
          acceptanceCriteria: ["x"],
        },
        { assignmentId: "asn_b", status: "leased", failureCode: null, acceptanceCriteria: ["y"] },
      ],
      responsibilities: [
        { assignmentId: "asn_a", binding: { responsibility: { taskPurpose: "old" } } },
        { assignmentId: "asn_b", binding: { responsibility: { taskPurpose: "live" } } },
      ],
      handoffs: { pendingIncoming: [] },
      peers: [],
      tasks: { assignments: [] },
    },
    planning: { workstream, sources: [] },
    trigger: { reasonCode: "r", nextAction: "dispatch", assignmentIds: [] },
    results: [],
  } as unknown as OwnerReasoningContext;
  const before = JSON.stringify(context);
  const prompt = ownerReasoningPromptContext(context) as {
    facts: {
      workstream: Record<string, unknown>;
      assignments: object[];
      responsibilities: object[];
    };
    planning: { workstream: unknown };
  };
  expect(prompt.facts.workstream).toEqual({ workstreamId: "wks_x", nextActions: ["Continue."] });
  expect(prompt.facts.assignments).toEqual([
    { assignmentId: "asn_a", status: "cancelled", failureCode: null },
    context.facts.assignments[1],
  ]);
  expect(prompt.facts.responsibilities[0]).toEqual({
    assignmentId: "asn_a",
    binding: "omitted_cancelled",
  });
  expect(prompt.facts.responsibilities[1]).toBe(context.facts.responsibilities[1]);
  expect(prompt.planning.workstream).toBe("identical_to_facts.workstream");
  expect(JSON.stringify(context)).toBe(before);
});

it("declares the context as data, so a next action that asks to copy a hash never refuses the turn (ADR-0608)", () => {
  const action = "Copy the release commit SHA exactly into the changelog.";
  const context = {
    schemaVersion: 1,
    kind: "work.owner_reasoning.context",
    basisHash: "sha256:x",
    facts: {
      workstream: { workstreamId: "wks_x", nextActions: [action] },
      assignments: [],
      responsibilities: [],
      handoffs: { pendingIncoming: [] },
      peers: [],
      tasks: { assignments: [] },
    },
    planning: { workstream: { workstreamId: "wks_x", nextActions: [action] }, sources: [] },
    trigger: { reasonCode: "r", nextAction: "dispatch", assignmentIds: [] },
    results: [],
  } as unknown as OwnerReasoningContext;
  const turn = ownerReasoningTurn(context, "2026-11-22T00:00:00.000Z");
  expect(turn.instructions).toContain(action);
  expect(() =>
    assertProviderTurnAsksNoHashCopy(turn.instructions, turn.untrustedInstructions),
  ).not.toThrow();
  expect(() => assertProviderTurnAsksNoHashCopy(turn.instructions)).toThrow(/asks to copy a hash/u);
});
