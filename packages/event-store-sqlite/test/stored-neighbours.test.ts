import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import type { EventEnvelope } from "@lervo/schemas";

import { type EventDraft, SQLiteEventStore } from "../src/index.js";
import { typeFilteredPageSql } from "../src/event-page-sql.js";
import { withStoredNeighbours } from "../src/stored-neighbours.js";
import { sqliteRows } from "../src/sqlite-row.js";

const projectId = "prj_01234567";
const policyVersion = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function requested(index: number): EventDraft {
  return {
    eventId: `evt_req_${String(index).padStart(8, "0")}`,
    projectId,
    runId: `run_${String(index).padStart(8, "0")}`,
    sessionId: "ses_01234567",
    type: "run.requested",
    occurredAt: "2026-10-05T00:00:00Z",
    actor: { kind: "user" },
    schemaVersion: 1,
    policyVersion,
    payload: {
      requestDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      role: "developer",
    },
  };
}

function causal(index: number): EventDraft {
  return {
    eventId: `evt_cau_${String(index).padStart(8, "0")}`,
    projectId,
    runId: `run_${String(index + 500).padStart(8, "0")}`,
    sessionId: "ses_01234567",
    type: "work.causality.recorded",
    occurredAt: "2026-10-05T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion: 2,
    policyVersion,
    payload: {
      workId: `wrk_${String(index).padStart(24, "0")}`,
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

/**
 * Five events: run.requested at 1, 3 and 5 between two of another type at 2 and 4. Every
 * filtered reader below reads only 1, 3 and 5, so a broken neighbour at 2 or 4 is seen only
 * through the stored-neighbour check.
 */
async function interleavedStore(): Promise<{ path: string; store: SQLiteEventStore }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-neighbours-"));
  temporaryRoots.push(root);
  const path = resolve(root, "state/events.sqlite");
  const store = await SQLiteEventStore.open({ path, projectId, writableEventSchemaVersion: 2 });
  store.append(requested(1));
  store.append(causal(2));
  store.append(requested(3));
  store.append(causal(4));
  store.append(requested(5));
  return { path, store };
}

const filteredReaders: [string, (store: SQLiteEventStore) => EventEnvelope[]][] = [
  ["one type", (store) => store.list({ types: ["run.requested"] })],
  ["several types", (store) => store.list({ types: ["run.requested", "run.absent"] })],
  ["one run", (store) => store.list({ runId: "run_00000003" })],
  [
    "one run, newest first",
    (store) => store.listNewestFirst({ runId: "run_00000003", types: ["run.requested"] }),
  ],
  ["newest first", (store) => store.listNewestFirst({ types: ["run.requested", "run.absent"] })],
];

function tamper(path: string, sql: string): void {
  const raw = new DatabaseSync(path);
  try {
    raw.exec(sql);
  } finally {
    raw.close();
  }
}

describe("stored-neighbour checks on filtered pages (ADR-0602)", () => {
  it("serves an intact store's filtered pages unchanged", async () => {
    const { store } = await interleavedStore();
    try {
      const sequences = filteredReaders.map(([, read]) => read(store).map((event) => event.seq));
      expect(sequences).toEqual([[1, 3, 5], [1, 3, 5], [3], [3], [5, 3, 1]]);
    } finally {
      store.close();
    }
  });

  for (const [broken, sql, rejects] of [
    [
      "the stored event before a page event names another hash",
      `DROP TRIGGER events_no_update; UPDATE events SET event_hash = 'sha256:${"e".repeat(64)}' WHERE seq = 2`,
      "at evt_req_00000003",
    ],
    [
      "the stored event after a page event names another predecessor",
      `DROP TRIGGER events_no_update; UPDATE events SET previous_hash = 'sha256:${"e".repeat(64)}' WHERE seq = 4`,
      "after evt_req_00000003",
    ],
    [
      "the stored event before a page event is gone",
      "DROP TRIGGER events_no_delete; DELETE FROM events WHERE seq = 2",
      "at evt_req_00000003",
    ],
  ] as const) {
    it(`rejects every filtered reader when ${broken}`, async () => {
      const { path, store } = await interleavedStore();
      tamper(path, sql);
      try {
        for (const [reader, read] of filteredReaders)
          expect(() => read(store), reader).toThrowError(
            expect.objectContaining({
              code: "integrity_failed",
              message: expect.stringContaining(rejects),
            }),
          );
      } finally {
        store.close();
      }
    });
  }

  it("finds each neighbour through the sequence index, not a scan", async () => {
    const { path, store } = await interleavedStore();
    store.close();
    const database = new DatabaseSync(path);
    try {
      for (const side of ["after", "before"] as const) {
        const plan = sqliteRows(
          database
            .prepare(
              `EXPLAIN QUERY PLAN ${withStoredNeighbours(typeFilteredPageSql(2, side), "ASC")}`,
            )
            .all(projectId, "a", 0, 10, projectId, "b", 0, 10, 10),
        ).map((row) => String(row.detail));
        // Both key columns: a join SQLite cannot match on seq searches the whole project's rows.
        for (const alias of ["earlier", "later"])
          expect(
            plan.some((step) =>
              new RegExp(`^SEARCH ${alias} USING .*\\(project_id=\\? AND seq=\\?\\)`).test(step),
            ),
          ).toBe(true);
        expect(plan.some((step) => /^SCAN (earlier|later)\b/.test(step))).toBe(false);
      }
    } finally {
      database.close();
    }
  });
});
