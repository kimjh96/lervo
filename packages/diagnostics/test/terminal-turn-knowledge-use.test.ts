// ADR-0898: each state of a turn's injected and used knowledge, with its source, or unknown with why.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createTerminalCoverageReport } from "@lervo/diagnostics";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  TerminalRuleUseReader,
  TerminalRuleUseRecords,
} from "../src/terminal-turn-knowledge-use.js";

const roots: string[] = [];
const projectId = "prj_turn_knowledge";
const hash = (letter: string) => `sha256:${letter.repeat(64)}`;
const rule = (letter: string) => `rule_${letter.repeat(24)}`;
const contextEventId = "evt_context_01234567";
const link = (startSeq: number | null) => ({ sessionDigest: hash("c"), startSeq });
const nothing: TerminalRuleUseRecords = {
  deliveredRuleIds: [],
  observedRuleIds: [],
  appliedRuleIds: [],
  unsettledDeliveries: 0,
  unobservableDeliveries: 0,
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const withoutUndefined = (payload: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));

/** One turn's report, whose Stops carry `stops` in order (undefined: a Stop with no link). */
async function knowledgeUse(
  stops: (ReturnType<typeof link> | undefined)[],
  ruleUse?: TerminalRuleUseReader,
  later: { at: string; session: string }[] = [],
  /** What every turn record holds instead of a Stop's fields; undefined leaves a field out. */
  ending: Record<string, unknown> = {},
) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-knowledge-use-"));
  roots.push(root);
  const events = await SQLiteEventStore.open({
    path: resolve(root, "events.sqlite"),
    projectId,
    writableEventSchemaVersion: 32,
  });
  const common = {
    projectId,
    runId: "run_unmanaged_0123456789abcdef01234567",
    sessionId: "ses_unmanaged_0123456789abcdef01234567",
    actor: { kind: "provider" as const, provider: "claude" as const },
    policyVersion: hash("a"),
  };
  try {
    const context = (eventId: string, occurredAt: string, session: string) =>
      events.append({
        ...common,
        schemaVersion: 1,
        eventId,
        type: "terminal.context.prepared",
        occurredAt,
        payload: {
          observationId: eventId.replace("evt", "tobs"),
          executionMode: "unmanaged",
          providerSessionDigest: session,
          providerTurnDigest: null,
          sourceSnapshotId: `ksnap_${"d".repeat(24)}`,
          queryDigest: hash("e"),
          contextHash: hash("f"),
          recommendationCount: 0,
          loadedDocuments: [],
        },
      });
    context(contextEventId, "2026-12-22T00:00:00.000Z", hash("d"));
    stops.forEach((knowledgeLink, index) =>
      events.append({
        ...common,
        schemaVersion: knowledgeLink === undefined ? 1 : 32,
        eventId: `evt_turn_0123456${index}`,
        type: "terminal.turn.observed",
        occurredAt: `2026-12-22T00:0${index + 1}:00.000Z`,
        payload: withoutUndefined({
          observationId: `tobs_turn_0123456${index}`,
          contextEventId,
          referenceEventIds: [],
          referenceCount: 0,
          referenceTelemetry: "observed",
          lifecycleStatus: "current",
          completionResult: "allowed",
          repositoryRevisionBefore: hash("9"),
          repositoryRevisionAfter: hash("9"),
          repositoryChanged: false,
          finalWorkstreamId: null,
          finalWorkstreamRevision: null,
          finalWorkstreamSnapshotHash: null,
          providerSessionDigest: hash("d"),
          providerTurnDigest: null,
          ...(knowledgeLink === undefined ? {} : { knowledgeLink }),
          ...ending,
        }),
      }),
    );
    later.forEach(({ at, session }, index) =>
      context(`evt_later_0123456${index}`, `2026-12-22T00:${at}:00.000Z`, session),
    );
    return createTerminalCoverageReport({
      projectId,
      events,
      ...(ruleUse === undefined ? {} : { ruleUse }),
    }).reports.find((report) => report.contextEventId === contextEventId)!.knowledgeUse;
  } finally {
    events.close();
  }
}
const recorded =
  (fields: Partial<TerminalRuleUseRecords>): TerminalRuleUseReader =>
  () =>
    new Map([[contextEventId, { ...nothing, ...fields }]]);
const unknown = (reason: string) => ({ status: "unknown", reason });

describe("a turn's rules", () => {
  it("are injected when the transcript showed them, naming the delivered ones it did not", async () => {
    const use = await knowledgeUse(
      [link(4)],
      recorded({
        deliveredRuleIds: [rule("a"), rule("b")],
        observedRuleIds: [rule("a")],
        unsettledDeliveries: 1,
      }),
    );
    expect(use!.rules).toEqual({
      injected: {
        status: "observed",
        evidence: "provider_transcript_match",
        ruleIds: [rule("a")],
        unobservedRuleIds: [rule("b")],
      },
      used: unknown("no_acknowledgement"),
    });
  });

  it("are used only by the agent's own word, whatever was injected", async () => {
    const use = await knowledgeUse([link(4)], recorded({ appliedRuleIds: [rule("a")] }));
    expect(use!.rules).toEqual({
      injected: unknown("no_rule_delivery"),
      used: { status: "stated", evidence: "agent_acknowledgement", ruleIds: [rule("a")] },
    });
  });

  it.each([
    ["not_observed_yet", { unsettledDeliveries: 1, unobservableDeliveries: 1 }],
    ["delivery_not_observable", { unobservableDeliveries: 1 }],
    ["transcript_unmatched", {}],
  ])("delivered but not seen are %s, never injected", async (reason, deliveries) => {
    const use = await knowledgeUse(
      [link(4)],
      recorded({ deliveredRuleIds: [rule("a")], ...deliveries }),
    );
    expect(use!.rules.injected).toEqual({ ...unknown(reason), unobservedRuleIds: [rule("a")] });
  });

  it.each([
    ["turn_not_observed", []],
    ["no_knowledge_link", [undefined]],
    ["turn_start_unknown", [link(null)]],
  ])("of a turn the store cannot be asked about are %s", async (reason, stops) => {
    const read = vi.fn<TerminalRuleUseReader>();
    const use = await knowledgeUse(stops, read);
    expect(use!.rules).toEqual({ injected: unknown(reason), used: unknown(reason) });
    expect(read).not.toHaveBeenCalled();
  });

  it("are unknown, never none, when the knowledge store does not read", async () => {
    const reason = unknown("knowledge_store_unreadable");
    expect((await knowledgeUse([link(4)], () => null))!.rules).toEqual({
      injected: reason,
      used: reason,
    });
  });

  it("are read from the first Stop's start to the session's next prompt, whatever came between", async () => {
    const read = vi.fn(recorded({}));
    await knowledgeUse([link(4), link(null)], read, [
      { at: "10", session: hash("0") },
      { at: "20", session: hash("d") },
      { at: "30", session: hash("d") },
    ]);
    await knowledgeUse([link(4)], read);
    const window = {
      contextEventId,
      sessionDigest: hash("c"),
      afterSeq: 4,
      from: "2026-12-22T00:00:00.000Z",
      stoppedAt: "2026-12-22T00:01:00.000Z",
    };
    expect(read.mock.calls).toEqual([
      [[{ ...window, before: "2026-12-22T00:20:00.000Z" }]],
      [[{ ...window, before: null }]],
    ]);
  });

  it("have no Stop in a turn another ending closed, and end at a cached-base prompt", async () => {
    const read = vi.fn(recorded({}));
    const later = [{ at: "20", session: hash("d") }];
    const ended = { completionResult: "not_checked" };
    await knowledgeUse([link(4)], read, later, { ...ended, ending: "session_start" });
    await knowledgeUse([link(4)], read, later, {
      ...ended,
      ending: "next_prompt",
      lifecycleStatus: "not_inspected",
      repositoryObservation: "unobserved",
      repositoryUnobservedReason: "cached_base_boundary",
      repositoryRevisionBefore: undefined,
      repositoryRevisionAfter: undefined,
      repositoryChanged: undefined,
      finalWorkstreamId: undefined,
      finalWorkstreamRevision: undefined,
      finalWorkstreamSnapshotHash: undefined,
    });
    expect(read.mock.calls.map(([[window]]) => [window!.stoppedAt, window!.before])).toEqual([
      [null, "2026-12-22T00:20:00.000Z"],
      [null, "2026-12-22T00:01:00.000Z"],
    ]);
  });
});

it("never claims a document as injected or used, and says nothing without a rule reader", async () => {
  expect((await knowledgeUse([link(4)], recorded({})))!.documents).toEqual({
    injected: unknown("unmanaged_no_adapter_receipt"),
    used: unknown("internal_use_unsupported"),
  });
  expect(await knowledgeUse([link(4)])).toBeUndefined();
});
