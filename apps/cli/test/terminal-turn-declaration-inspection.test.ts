import { describe, expect, it } from "vitest";

import { longHistoryEvents } from "../../../packages/storage-contract/test/listed-event-source.fixture.js";
import { event } from "../../../packages/work-controller/test/fixtures.js";
import { inspectTurnDeclaration } from "../src/terminal-turn-declaration-inspection.js";

const REVISION = `sha256:${"a".repeat(64)}`;
const CONTEXT_EVENT = "evt_context_01234567";

function inspect(declared: Record<string, unknown> | null) {
  const recorded = event(1, "terminal.turn.declared", "run_terminal0001", {
    declarationId: "tdecl_0123456789abcdef",
    contextEventId: declared === null ? "evt_context_76543210" : CONTEXT_EVENT,
    repositoryRevision: REVISION,
    taskMode: "change",
    canonicalizationDisposition: "canonical_sources_updated",
    knowledgeDisposition: "refreshed",
    deliberationDisposition: "not_requested",
    deliberationId: null,
    declaredAt: "2026-08-24T00:00:00.000Z",
    ...declared,
  });
  const long = longHistoryEvents([
    { ...recorded, actor: { ...recorded.actor, kind: "agent" as const, provider: "claude" } },
  ]);
  const { issues, knowledgeInspectionRequired } = inspectTurnDeclaration(
    { list: long.list, latest: () => long.head } as Parameters<typeof inspectTurnDeclaration>[0],
    { contextEventId: CONTEXT_EVENT, observationId: "tobs_1", provider: "claude" },
    REVISION,
  );
  return { codes: issues.map((issue) => issue.code), knowledgeInspectionRequired };
}

describe("a changed turn's declaration", () => {
  it("asks for knowledge inspection when a current declaration says it is settled", () => {
    expect(inspect({})).toEqual({ codes: [], knowledgeInspectionRequired: true });
  });

  it("leaves pending work to the background without an issue", () => {
    expect(inspect({ knowledgeDisposition: "pending_background" })).toEqual({
      codes: [],
      knowledgeInspectionRequired: false,
    });
  });

  it.each([
    ["turn_declaration_missing", null],
    ["turn_declaration_stale", { repositoryRevision: `sha256:${"b".repeat(64)}` }],
    ["knowledge_disposition_invalid", { knowledgeDisposition: "not_applicable_read_only" }],
    [
      "deliberation_declaration_invalid",
      { deliberationDisposition: "completed", deliberationId: "dlb_0123456789abcdef" },
    ],
  ])("reports %s and inspects no knowledge", (code, declared) => {
    expect(inspect(declared)).toEqual({ codes: [code], knowledgeInspectionRequired: false });
  });

  it("reports a read-only canonicalization and still inspects settled knowledge", () => {
    expect(inspect({ canonicalizationDisposition: "not_applicable_read_only" })).toEqual({
      codes: ["canonicalization_disposition_invalid"],
      knowledgeInspectionRequired: true,
    });
  });
});
