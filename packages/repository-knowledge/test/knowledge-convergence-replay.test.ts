import { expect, it } from "vitest";
import type { EventEnvelope } from "@lervo/schemas";
import type { ListEventsOptions, OutboxStore } from "@lervo/storage-contract";

import {
  replayKnowledgeConvergence,
  replayOpenKnowledgeConvergenceObligation,
  resumeKnowledgeConvergenceReplay,
} from "../src/knowledge-convergence-replay.js";

type Draft = Pick<EventEnvelope, "type"> & { payload: Record<string, unknown> };

/** An event store that counts the events it hands to a replay. */
function store(prefix: string, drafts: readonly Draft[]) {
  const events: EventEnvelope[] = [];
  let read = 0;
  const append = (draft: Draft) => {
    const seq = events.length + 1;
    events.push({
      ...draft,
      seq,
      runId: `run-${String(draft.payload.obligationId)}`,
      eventId: `${prefix}-${String(seq)}`,
      eventHash: `${prefix}-hash-${String(seq)}`,
    } as unknown as EventEnvelope);
  };
  drafts.forEach(append);
  return {
    append,
    read: () => read,
    outbox: {
      get: (eventId: string) => events.find((event) => event.eventId === eventId) ?? null,
      list: ({ afterSeq = 0, limit = 1_000, runId }: ListEventsOptions = {}) => {
        const page = events
          .filter((event) => event.seq > afterSeq && (runId ?? event.runId) === event.runId)
          .slice(0, limit);
        read += page.length;
        return page;
      },
    } as unknown as OutboxStore,
  };
}

const baseline = (obligationId: string): Draft => ({
  type: "repository.knowledge.baseline.requested",
  payload: { obligationId },
});
/** Binds the first stage of an obligation to the baseline recorded at `seq`. */
const stage = (prefix: string, obligationId: string, seq: number): Draft => ({
  type: "repository.knowledge.stage.recorded",
  payload: {
    obligationId,
    predecessorEventId: `${prefix}-${String(seq)}`,
    predecessorEventHash: `${prefix}-hash-${String(seq)}`,
    state: "current",
  },
});
const verified = (prefix: string, obligationId: string, seq: number): Draft => ({
  type: "repository.knowledge.convergence.recorded",
  payload: {
    obligationId,
    originalEventId: `${prefix}-${String(seq)}`,
    originalEventHash: `${prefix}-hash-${String(seq)}`,
    terminalState: "current",
  },
});

const history = (prefix: string): Draft[] => [
  baseline("one"),
  stage(prefix, "one", 1),
  verified(prefix, "one", 1),
  baseline("two"),
  stage(prefix, "two", 4),
];

it("resumes at every point with the rows of a full replay and reads only what is new", () => {
  const drafts = history("a");
  for (let stop = 0; stop <= drafts.length; stop++) {
    const f = store("a", drafts.slice(0, stop));
    const first = resumeKnowledgeConvergenceReplay(f.outbox, null);
    const before = structuredClone(first);
    drafts.slice(stop).forEach(f.append);
    const already = f.read();
    const resumed = resumeKnowledgeConvergenceReplay(f.outbox, first.state);
    expect(f.read() - already).toBe(drafts.length - stop);
    expect(resumed.rows).toEqual(replayKnowledgeConvergence(f.outbox));
    // The caller still holds the earlier rows, so a later replay must not rewrite them.
    expect(first).toEqual(before);
  }
});

it("reads a replaced store from the start instead of joining two histories", () => {
  const old = store("a", history("a"));
  const { state } = resumeKnowledgeConvergenceReplay(old.outbox, null);
  const replaced = store("b", [...history("b"), baseline("three")]);
  const resumed = resumeKnowledgeConvergenceReplay(replaced.outbox, state);
  expect(resumed.rows).toEqual(replayKnowledgeConvergence(replaced.outbox));
  expect(resumed.rows.map((row) => row.baseline.payload.obligationId)).toEqual([
    "one",
    "two",
    "three",
  ]);
});

it("reads one open obligation from its own events only", () => {
  const f = store("a", history("a"));
  const two = replayOpenKnowledgeConvergenceObligation(f.outbox, "a-4");
  // The baseline and the stage of "two", not the three events of "one".
  expect(f.read()).toBe(2);
  expect(two).toEqual(replayKnowledgeConvergence(f.outbox).find((row) => row.outcome === null));
  expect(two?.latest?.eventId).toBe("a-5");
});

it("answers no obligation once it ended, or for an event that is no stored baseline", () => {
  const f = store("a", history("a"));
  expect(replayOpenKnowledgeConvergenceObligation(f.outbox, "a-1")).toBeNull();
  expect(replayOpenKnowledgeConvergenceObligation(f.outbox, "a-5")).toBeNull();
  expect(replayOpenKnowledgeConvergenceObligation(f.outbox, "a-9")).toBeNull();
});
