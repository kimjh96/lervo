import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { type EventDraft, SQLiteEventStore } from "../src/index.js";

const projectId = "prj_01234567";
const policyVersion = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const kept = "run.requested";
const other = "work.causality.recorded";

function frame(index: number, occurredAt: string) {
  return {
    eventId: `evt_win_${String(index).padStart(8, "0")}`,
    projectId,
    runId: `run_${String(index).padStart(8, "0")}`,
    sessionId: "ses_01234567",
    occurredAt,
    policyVersion,
  };
}

function requested(index: number, occurredAt: string): EventDraft {
  return {
    ...frame(index, occurredAt),
    type: kept,
    actor: { kind: "user" },
    schemaVersion: 1,
    payload: {
      requestDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      role: "developer",
    },
  };
}

function causal(index: number, occurredAt: string): EventDraft {
  return {
    ...frame(index, occurredAt),
    type: other,
    actor: { kind: "system" },
    schemaVersion: 2,
    payload: {
      workId: `wrk_${"0".repeat(24)}`,
      executionContractVersion: 1,
      relationship: "root",
      parentRunId: null,
      retryOfRunId: null,
      attemptOrdinal: 1,
      workstreamId: null,
      assignmentId: null,
      agentId: null,
    },
  };
}

async function store(): Promise<{ store: SQLiteEventStore; path: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-event-window-"));
  temporaryRoots.push(root);
  const path = resolve(root, "state/events.sqlite");
  return {
    store: await SQLiteEventStore.open({ path, projectId, writableEventSchemaVersion: 2 }),
    path,
  };
}

describe("the first sequence of a time window", () => {
  it("compares instants, not text, and misses no event a later sequence wrote earlier", async () => {
    const { store: events, path } = await store();
    // seq 2 is 10:00Z written with an offset, which sorts after 11:00Z as text; seq 5 is out of order.
    events.append(requested(1, "2026-10-05T10:00:00.000Z"));
    events.append(requested(2, "2026-10-05T19:00:00+09:00"));
    events.append(requested(3, "2026-10-05T12:00:00Z"));
    events.append(causal(4, "2026-10-05T13:00:00.000Z"));
    events.append(requested(5, "2026-10-05T09:00:00.000Z"));
    const first = (types: string[], occurredAt: string) =>
      events.firstSeqOccurredFrom({ types, occurredAt });

    expect(first([kept], "2026-10-05T11:00:00.000Z")).toBe(3);
    expect(first([kept], "2026-10-05T20:00:00+09:00")).toBe(3);
    expect(first([kept], "2026-10-05T12:00:00.000Z")).toBe(3);
    expect(first([kept], "2026-10-05T09:30:00.000Z")).toBe(1);
    expect(first([kept], "2026-10-05T08:00:00.000Z")).toBe(1);
    expect(first([kept], "2026-10-05T12:30:00.000Z")).toBeNull();
    expect(first([kept, other], "2026-10-05T12:30:00.000Z")).toBe(4);
    expect(first(["run.absent"], "2026-10-05T08:00:00.000Z")).toBeNull();
    expect(() => first([], "2026-10-05T08:00:00.000Z")).toThrow(RangeError);
    expect(() => first([kept], "yesterday")).toThrow(RangeError);
    events.close();

    const database = new DatabaseSync(path, { readOnly: true });
    const index = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get("events_type_occurred");
    database.close();
    expect(index).toEqual({ name: "events_type_occurred" });
  });
});
