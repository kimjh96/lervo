import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { computeEventHash } from "@lervo/event-contract";
import type { EventEnvelope } from "@lervo/schemas";
import type { ListEventsOptions } from "@lervo/storage-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EXECUTION_EVIDENCE_ANCHOR_PATH,
  type ExecutionEvidenceAnchor,
} from "../src/execution-evidence-anchor.js";
import { collectExecutionEventSourcePages } from "../src/paged-execution-event-source.js";
import { collectRecentExecutionEventSources } from "../src/recent-execution-event-source.js";
import { EXECUTION_EVIDENCE_WINDOW_PATH } from "../src/execution-evidence-window-file.js";
import { collectVerifiedExecutionWindow } from "../src/verified-execution-window.js";

const invalid = expect.objectContaining({ code: "knowledge_evidence_source_invalid" });
const audited = new Date("2026-12-08T00:00:00.000Z");
const hours = (count: number) => new Date(audited.getTime() + count * 60 * 60 * 1_000);

/** Every third event is one no evidence source selects; the rest are execution events. */
function append(
  rows: EventEnvelope[],
  count: number,
  shape: (seq: number) => { documentBytes?: number; payload?: Record<string, unknown> } = (
    seq,
  ) => ({
    documentBytes: (seq % 7) * 50,
  }),
): EventEnvelope[] {
  for (let index = 0; index < count; index += 1) {
    const seq = rows.length + 1;
    const execution = seq % 3 !== 0;
    const { documentBytes = 0, payload } = shape(seq);
    const body: Omit<EventEnvelope, "eventHash"> = {
      eventId: `evt_anchor${String(seq).padStart(8, "0")}`,
      projectId: "prj_anchorfixture",
      runId: "run_anchorfixture",
      sessionId: "ses_anchorfixture",
      seq,
      type: execution ? "context.selected" : "provider.process.observed",
      occurredAt: "2026-12-08T00:00:00.000Z",
      actor: { kind: "user" },
      schemaVersion: 1,
      policyVersion: `sha256:${"b".repeat(64)}`,
      payload: execution ? (payload ?? { documentId: "a".repeat(documentBytes) }) : {},
      previousHash: rows.at(-1)?.eventHash ?? null,
    };
    rows.push({ ...body, eventHash: computeEventHash(body) });
  }
  return rows;
}

/** A store over `rows` that counts the events each read returns. */
function counted(rows: EventEnvelope[], options: { newestFirst?: boolean } = {}) {
  const reads = { forward: 0, newest: 0, forwardFrom: [] as number[] };
  const listNewestFirst = (list: {
    types: readonly string[];
    beforeSeq?: number;
    limit?: number;
  }) => {
    const page: EventEnvelope[] = [];
    for (let seq = Math.min((list.beforeSeq ?? Infinity) - 1, rows.length); seq >= 1; seq -= 1) {
      if (page.length >= (list.limit ?? 100)) break;
      if (list.types.includes(rows[seq - 1]!.type)) page.push(rows[seq - 1]!);
    }
    reads.newest += page.length;
    return page;
  };
  return {
    reads,
    latest: () => rows.at(-1) ?? null,
    list: (list: ListEventsOptions = {}) => {
      const page = rows.slice(list.afterSeq ?? 0).slice(0, list.limit ?? 1_000);
      reads.forward += page.length;
      reads.forwardFrom.push(list.afterSeq ?? 0);
      return page;
    },
    get: (eventId: string) => rows.find((row) => row.eventId === eventId) ?? null,
    ...(options.newestFirst === false ? {} : { listNewestFirst }),
  };
}

function reset(store: ReturnType<typeof counted>) {
  store.reads.forward = 0;
  store.reads.newest = 0;
  store.reads.forwardFrom.length = 0;
}

let root: string;
const anchorFile = () => resolve(root, EXECUTION_EVIDENCE_ANCHOR_PATH);
const anchor = () => JSON.parse(readFileSync(anchorFile(), "utf8")) as ExecutionEvidenceAnchor;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-evidence-anchor-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("execution evidence resumed from a verified anchor (ADR-0778)", () => {
  it.each([
    { label: "count-bound", maximumEvents: 25, maximumBytes: 64 * 1024 * 1024 },
    { label: "byte-bound", maximumEvents: 10_000, maximumBytes: 30_000 },
    { label: "unbounded", maximumEvents: 10_000, maximumBytes: 64 * 1024 * 1024 },
  ])(
    "reads only the events appended since the anchor and returns the full walk's $label window",
    ({ maximumEvents, maximumBytes }) => {
      const rows = append([], 3_000);
      const events = counted(rows);
      const bounds = { maximumEvents, maximumBytes };
      collectVerifiedExecutionWindow({ events, ...bounds, anchorRoot: root, now: audited });
      expect(events.reads.forwardFrom[0]).toBe(0);
      expect(events.reads.forward).toBe(3_000);
      expect(anchor()).toMatchObject({ seq: 3_000, auditedAt: audited.toISOString() });

      append(rows, 40);
      reset(events);
      const resumed = collectVerifiedExecutionWindow({
        events,
        ...bounds,
        anchorRoot: root,
        now: hours(1),
      });
      expect(events.reads.forward).toBe(40);
      expect(events.reads.forwardFrom).toEqual([3_000]);
      expect(events.reads.newest).toBeLessThanOrEqual(Math.min(maximumEvents, 2_027) + 1_000);
      expect(resumed).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
      // The resumed collection advances the anchor and keeps the time of the last full walk.
      expect(anchor()).toMatchObject({ seq: 3_040, auditedAt: audited.toISOString() });
    },
  );

  it("ends the window at an event too large for it, as the full walk does", () => {
    const rows = append([], 60, (seq) => ({ documentBytes: seq === 50 ? 7_000 : 10 }));
    const bounds = { maximumEvents: 1_000, maximumBytes: 6_000 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });
    append(rows, 5, () => ({ documentBytes: 10 }));
    const resumed = collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: hours(1),
    });
    expect(resumed).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
    expect(resumed[0]!.path).toBe("@event/evt_anchor00000052");
  });

  it("walks the whole history again when the audit is a day old, the anchor is foreign, or the store cannot resume", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });

    const late = counted(rows);
    collectVerifiedExecutionWindow({ events: late, ...bounds, anchorRoot: root, now: hours(24) });
    expect(late.reads.forwardFrom[0]).toBe(0);
    expect(anchor().auditedAt).toBe(hours(24).toISOString());

    for (const change of [
      { eventHash: `sha256:${"f".repeat(64)}` },
      { seq: 301 },
      { projectId: "prj_otherfixture" },
      { adapter: "execution-event-v0" },
      { auditedAt: hours(30).toISOString() },
    ]) {
      writeFileSync(anchorFile(), JSON.stringify({ ...anchor(), ...change }));
      const events = counted(rows);
      collectVerifiedExecutionWindow({ events, ...bounds, anchorRoot: root, now: hours(25) });
      expect(events.reads.forwardFrom[0]).toBe(0);
    }

    const withoutNewestFirst = counted(rows, { newestFirst: false });
    collectVerifiedExecutionWindow({
      events: withoutNewestFirst,
      ...bounds,
      anchorRoot: root,
      now: hours(26),
    });
    expect(withoutNewestFirst.reads.forwardFrom[0]).toBe(0);

    writeFileSync(anchorFile(), "not json");
    const unreadable = counted(rows);
    collectVerifiedExecutionWindow({
      events: unreadable,
      ...bounds,
      anchorRoot: root,
      now: hours(26),
    });
    expect(unreadable.reads.forwardFrom[0]).toBe(0);
  });

  it("fails closed when the events after the anchor do not extend it or hold unsafe evidence", () => {
    const rows = append([], 30);
    collectRecentExecutionEventSources({
      events: counted(rows),
      maximumEvents: 2,
      anchorRoot: root,
      now: audited,
    });
    const unsafe = append([...rows], 6, (seq) =>
      seq === 31 ? { payload: { documentId: "a", prompt: "private-new-source" } } : {},
    );
    expect(() =>
      collectRecentExecutionEventSources({
        events: counted(unsafe),
        maximumEvents: 2,
        anchorRoot: root,
        now: hours(1),
      }),
    ).toThrowError(invalid);

    const broken = append([...rows], 2);
    broken[30] = { ...broken[30]!, previousHash: `sha256:${"e".repeat(64)}` };
    expect(() =>
      collectRecentExecutionEventSources({
        events: counted(broken),
        maximumEvents: 2,
        anchorRoot: root,
        now: hours(1),
      }),
    ).toThrowError(invalid);
  });

  it("records no anchor without a root and keeps paging the same window with one", () => {
    const rows = append([], 600);
    const limits = { maxFiles: 100, maxTotalBytes: 64 * 1024 * 1024 };
    collectExecutionEventSourcePages({ events: counted(rows), limits, now: audited });
    expect(existsSync(anchorFile())).toBe(false);

    collectExecutionEventSourcePages({
      events: counted(rows),
      limits,
      anchorRoot: root,
      now: audited,
    });
    append(rows, 12);
    const events = counted(rows);
    const pages = collectExecutionEventSourcePages({
      events,
      limits,
      anchorRoot: root,
      now: hours(2),
    });
    expect(events.reads.forward).toBe(12);
    expect(pages).toEqual(collectExecutionEventSourcePages({ events: counted(rows), limits }));
  });
});

describe("the verified window carried forward with the anchor (ADR-0794)", () => {
  const windowFile = () => resolve(root, EXECUTION_EVIDENCE_WINDOW_PATH);

  it.each([
    { label: "count-bound", maximumEvents: 25, maximumBytes: 64 * 1024 * 1024, appended: 40 },
    { label: "byte-bound", maximumEvents: 10_000, maximumBytes: 30_000, appended: 40 },
    { label: "unbounded", maximumEvents: 10_000, maximumBytes: 64 * 1024 * 1024, appended: 40 },
    { label: "replaced", maximumEvents: 25, maximumBytes: 64 * 1024 * 1024, appended: 90 },
  ])(
    "reads no window newest first and returns the full walk's $label window",
    ({ maximumEvents, maximumBytes, appended }) => {
      const rows = append([], 3_000);
      const bounds = { maximumEvents, maximumBytes };
      collectVerifiedExecutionWindow({
        events: counted(rows),
        ...bounds,
        anchorRoot: root,
        now: audited,
      });
      for (const hour of [1, 2]) {
        append(rows, appended);
        const events = counted(rows);
        const carried = collectVerifiedExecutionWindow({
          events,
          ...bounds,
          anchorRoot: root,
          now: hours(hour),
        });
        expect(events.reads.newest).toBe(0);
        expect(events.reads.forward).toBe(appended);
        expect(carried).toEqual(
          collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }),
        );
        // The database holds the window alone: members that left it are deleted.
        const db = new DatabaseSync(windowFile(), { readOnly: true });
        const held = db.prepare("SELECT event_id FROM members ORDER BY position").all() as {
          event_id: string;
        }[];
        db.close();
        expect(held.map((row) => `@event/${row.event_id}`)).toEqual(
          carried.map((source) => source.path),
        );
      }
    },
  );

  it("carries an event too large for the window like the full walk", () => {
    const rows = append([], 60, () => ({ documentBytes: 10 }));
    const bounds = { maximumEvents: 1_000, maximumBytes: 6_000 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });
    append(rows, 8, (seq) => ({ documentBytes: seq === 64 ? 7_000 : 10 }));
    const events = counted(rows);
    const carried = collectVerifiedExecutionWindow({
      events,
      ...bounds,
      anchorRoot: root,
      now: hours(1),
    });
    expect(events.reads.newest).toBe(0);
    expect(carried).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
    expect(carried[0]!.path).toBe("@event/evt_anchor00000065");
  });

  it("serves a smaller window from a larger one and keeps the larger one", () => {
    const rows = append([], 600);
    const pages = { maxFiles: 200, maxTotalBytes: 64 * 1024 * 1024 };
    collectExecutionEventSourcePages({
      events: counted(rows),
      limits: pages,
      anchorRoot: root,
      now: audited,
    });
    append(rows, 9);
    const recent = counted(rows);
    expect(
      collectRecentExecutionEventSources({
        events: recent,
        maximumEvents: 30,
        anchorRoot: root,
        now: hours(1),
      }),
    ).toEqual(collectRecentExecutionEventSources({ events: counted(rows), maximumEvents: 30 }));
    expect(recent.reads.newest).toBe(0);

    append(rows, 9);
    const paged = counted(rows);
    expect(
      collectExecutionEventSourcePages({
        events: paged,
        limits: pages,
        anchorRoot: root,
        now: hours(2),
      }),
    ).toEqual(collectExecutionEventSourcePages({ events: counted(rows), limits: pages }));
    expect(paged.reads.newest).toBe(0);
  });

  /** Counts the members each newest-first member read returns, until `restore` is called. */
  function countMemberReads() {
    const prepare = DatabaseSync.prototype.prepare;
    const counts = { rows: 0 };
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      const statement = prepare.call(this, sql);
      if (sql !== "SELECT * FROM members ORDER BY position DESC") return statement;
      const iterate = statement.iterate.bind(statement);
      statement.iterate = function* (...parameters: Parameters<typeof iterate>) {
        for (const row of iterate(...parameters)) {
          counts.rows += 1;
          yield row;
        }
      } as typeof statement.iterate;
      return statement;
    });
    return { counts, restore: () => spy.mockRestore() };
  }

  const heldPaths = () => {
    const db = new DatabaseSync(windowFile(), { readOnly: true });
    try {
      return (
        db.prepare("SELECT event_id FROM members ORDER BY position").all() as { event_id: string }[]
      ).map((row) => `@event/${row.event_id}`);
    } finally {
      db.close();
    }
  };

  it.each([
    { label: "count", small: { maximumEvents: 30, maximumBytes: 64 * 1024 * 1024 } },
    { label: "byte", small: { maximumEvents: 150, maximumBytes: 2_000 } },
  ])(
    "reads only the newest members within a smaller reader's $label bound and keeps the larger window whole (ADR-0834)",
    ({ small }) => {
      const rows = append([], 600);
      const large = { maximumEvents: 200, maximumBytes: 64 * 1024 * 1024 };
      collectVerifiedExecutionWindow({
        events: counted(rows),
        ...large,
        anchorRoot: root,
        now: audited,
      });
      // The members the smaller reader can use, of the 200 the window holds.
      const usable = collectVerifiedExecutionWindow({ events: counted(rows), ...small }).length;
      expect(usable).toBeLessThan(200);
      append(rows, 9);
      const reads = countMemberReads();
      let sources;
      const events = counted(rows);
      try {
        sources = collectVerifiedExecutionWindow({
          events,
          ...small,
          anchorRoot: root,
          now: hours(1),
        });
      } finally {
        reads.restore();
      }
      expect(events.reads.newest).toBe(0);
      expect(sources).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...small }));
      // The read stops at the first member that would leave the bound, not at the window's end.
      expect(reads.counts.rows).toBe(usable + 1);
      // The smaller reader appended to the larger window and trimmed it to the larger bounds.
      expect(heldPaths()).toEqual(
        collectVerifiedExecutionWindow({ events: counted(rows), ...large }).map(
          (source) => source.path,
        ),
      );
      append(rows, 9);
      const next = counted(rows);
      expect(
        collectVerifiedExecutionWindow({ events: next, ...large, anchorRoot: root, now: hours(2) }),
      ).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...large }));
      expect(next.reads.newest).toBe(0);
    },
  );

  it.each([
    { label: "has no totals", edit: "DELETE FROM window_totals" },
    {
      label: "has totals that name other members",
      edit: "UPDATE window_totals SET newest_position = newest_position + 1, member_count = 0, member_bytes = 0",
    },
    {
      label: "lost its oldest member",
      edit: "DELETE FROM members WHERE position = (SELECT min(position) FROM members)",
    },
  ])(
    "counts the members again when the window $label, as a build from before ADR-0834 leaves it",
    ({ edit }) => {
      const rows = append([], 300);
      const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
      collectVerifiedExecutionWindow({
        events: counted(rows),
        ...bounds,
        anchorRoot: root,
        now: audited,
      });
      const db = new DatabaseSync(windowFile());
      try {
        db.exec(edit);
      } finally {
        db.close();
      }
      append(rows, 12);
      const events = counted(rows);
      const sources = collectVerifiedExecutionWindow({
        events,
        ...bounds,
        anchorRoot: root,
        now: hours(1),
      });
      expect(events.reads.newest).toBe(0);
      expect(sources).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
      expect(heldPaths()).toEqual(sources.map((source) => source.path));
    },
  );

  /**
   * Replaces the members as a build from before ADR-0834 does when its audit walks the whole history
   * again: every member anew under the same head, with its own bounds, and no totals.
   */
  const replaceAsBefore0834 = (
    sources: { path: string; title: string; content: string }[],
    bounds: { maximumEvents: number; maximumBytes: number },
  ) => {
    const db = new DatabaseSync(windowFile());
    try {
      db.exec("BEGIN");
      db.exec("DELETE FROM members");
      const insert = db.prepare(
        "INSERT INTO members (event_id, type, content, content_hash) VALUES (?, ?, ?, ?)",
      );
      for (const source of sources)
        insert.run(
          source.path.slice("@event/".length),
          source.title.slice(0, -" event".length),
          source.content,
          createHash("sha256").update(source.content).digest("hex"),
        );
      db.prepare("UPDATE header SET maximum_events = ?, maximum_bytes = ?").run(
        bounds.maximumEvents,
        bounds.maximumBytes,
      );
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  };

  it.each([
    { label: "a smaller", before: { maximumEvents: 20, maximumBytes: 64 * 1024 * 1024 } },
    { label: "a larger", before: { maximumEvents: 200, maximumBytes: 64 * 1024 * 1024 } },
  ])(
    "counts the members again after a build from before ADR-0834 replaced them with $label window under the same head",
    ({ before }) => {
      const rows = append([], 600);
      collectVerifiedExecutionWindow({
        events: counted(rows),
        maximumEvents: 50,
        maximumBytes: 64 * 1024 * 1024,
        anchorRoot: root,
        now: audited,
      });
      replaceAsBefore0834(
        collectVerifiedExecutionWindow({ events: counted(rows), ...before }),
        before,
      );
      for (let hour = 1; hour <= 10; hour += 1) {
        append(rows, 12);
        const events = counted(rows);
        const sources = collectVerifiedExecutionWindow({
          events,
          ...before,
          anchorRoot: root,
          now: hours(hour),
        });
        expect(events.reads.newest).toBe(0);
        expect(sources).toEqual(
          collectVerifiedExecutionWindow({ events: counted(rows), ...before }),
        );
        expect(heldPaths()).toEqual(sources.map((source) => source.path));
      }
    },
  );

  it("keeps the totals with the members, so an append does not count them again (ADR-0834)", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });
    const prepare = DatabaseSync.prototype.prepare;
    let counts = 0;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql.startsWith("SELECT count(*) AS count")) counts += 1;
      return prepare.call(this, sql);
    });
    try {
      for (let hour = 1; hour <= 3; hour += 1) {
        append(rows, 12);
        const sources = collectVerifiedExecutionWindow({
          events: counted(rows),
          ...bounds,
          anchorRoot: root,
          now: hours(hour),
        });
        expect(sources).toEqual(
          collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }),
        );
      }
    } finally {
      spy.mockRestore();
    }
    expect(counts).toBe(0);
  });

  it("reads the header and the members from one snapshot while another collection moves the window", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });
    const throughH1 = append(rows, 6).slice();
    append(rows, 6);
    const prepare = DatabaseSync.prototype.prepare;
    let raced = false;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!raced && sql.startsWith("SELECT * FROM members")) {
        raced = true;
        // Between this collection's header read and its members read, another one moves the
        // window from the anchor this collection holds to a later head.
        collectVerifiedExecutionWindow({
          events: counted(throughH1),
          ...bounds,
          anchorRoot: root,
          now: hours(1),
        });
      }
      return prepare.call(this, sql);
    });
    try {
      const events = counted(rows);
      const sources = collectVerifiedExecutionWindow({
        events,
        ...bounds,
        anchorRoot: root,
        now: hours(2),
      });
      expect(raced).toBe(true);
      expect(events.reads.newest).toBe(0);
      expect(new Set(sources.map((source) => source.path)).size).toBe(sources.length);
      expect(sources).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    { label: "ahead of", anchorSeq: (window: number) => window + 6 },
    { label: "behind", anchorSeq: (window: number) => window - 6 },
  ])(
    "extends the window from its own head when a collection left the anchor $label it",
    ({ anchorSeq }) => {
      const rows = append([], 300);
      const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
      collectVerifiedExecutionWindow({
        events: counted(rows),
        ...bounds,
        anchorRoot: root,
        now: audited,
      });
      append(rows, 12);
      // A collection that wrote only the anchor: one that lost the window to a racing one, or a
      // build that keeps no window. The window still runs through 300.
      const moved = rows[anchorSeq(300) - 1]!;
      writeFileSync(
        anchorFile(),
        `${JSON.stringify({ ...anchor(), seq: moved.seq, eventId: moved.eventId, eventHash: moved.eventHash })}\n`,
      );
      append(rows, 6);
      const events = counted(rows);
      const sources = collectVerifiedExecutionWindow({
        events,
        ...bounds,
        anchorRoot: root,
        now: hours(1),
      });
      expect(events.reads.newest).toBe(0);
      expect(events.reads.forwardFrom).toEqual([300]);
      expect(new Set(sources.map((source) => source.path)).size).toBe(sources.length);
      expect(sources).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
      expect(anchor()).toMatchObject({ seq: 318, auditedAt: audited.toISOString() });

      append(rows, 3);
      const next = counted(rows);
      collectVerifiedExecutionWindow({ events: next, ...bounds, anchorRoot: root, now: hours(2) });
      expect(next.reads.newest).toBe(0);
      expect(next.reads.forwardFrom).toEqual([318]);
    },
  );

  it("writes nothing when another collection that read the same window moved it first", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });
    const through310 = append(rows, 10).slice();
    append(rows, 2);
    const exec = DatabaseSync.prototype.exec;
    let raced = false;
    const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!raced && sql === "BEGIN IMMEDIATE") {
        raced = true;
        // This collection read the window through 300; before it writes, another one that read
        // the same window writes it through 312.
        collectVerifiedExecutionWindow({
          events: counted(rows),
          ...bounds,
          anchorRoot: root,
          now: hours(1),
        });
      }
      return exec.call(this, sql);
    });
    try {
      const sources = collectVerifiedExecutionWindow({
        events: counted(through310),
        ...bounds,
        anchorRoot: root,
        now: hours(1),
      });
      expect(raced).toBe(true);
      expect(sources).toEqual(
        collectVerifiedExecutionWindow({ events: counted(through310), ...bounds }),
      );
    } finally {
      spy.mockRestore();
    }
    const db = new DatabaseSync(windowFile(), { readOnly: true });
    const header = db.prepare("SELECT through_seq FROM header").get() as { through_seq: number };
    const held = db.prepare("SELECT event_id FROM members ORDER BY position").all() as {
      event_id: string;
    }[];
    db.close();
    expect(header.through_seq).toBe(312);
    expect(new Set(held.map((row) => row.event_id)).size).toBe(held.length);
    expect(held.map((row) => `@event/${row.event_id}`)).toEqual(
      collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }).map(
        (source) => source.path,
      ),
    );
  });

  it("reads the window newest first when it runs through an event after the observed head", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: audited,
    });
    append(rows, 12);
    collectVerifiedExecutionWindow({
      events: counted(rows),
      ...bounds,
      anchorRoot: root,
      now: hours(1),
    });
    // This collection observed the head at 306; the window was written through 312 since, and
    // the store already holds its events. The anchor is one this collection can use.
    const observed = rows[305]!;
    writeFileSync(
      anchorFile(),
      `${JSON.stringify({ ...anchor(), seq: 300, eventId: rows[299]!.eventId, eventHash: rows[299]!.eventHash })}\n`,
    );
    const events = { ...counted(rows), latest: () => observed };
    const sources = collectVerifiedExecutionWindow({
      events,
      ...bounds,
      anchorRoot: root,
      now: hours(2),
    });
    expect(events.reads.newest).toBeGreaterThan(0);
    expect(sources).toEqual(
      collectVerifiedExecutionWindow({ events: counted(rows.slice(0, 306)), ...bounds }),
    );
  });

  it("reads the window newest first again when the carried window does not hold", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    const collect = (hour: number) => {
      const events = counted(rows);
      const sources = collectVerifiedExecutionWindow({
        events,
        ...bounds,
        anchorRoot: root,
        now: hours(hour),
      });
      expect(sources).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
      return events.reads.newest;
    };
    const edit = (statement: (db: DatabaseSync) => void) => () => {
      const db = new DatabaseSync(windowFile());
      try {
        statement(db);
      } finally {
        db.close();
      }
    };
    const sql = (text: string) => edit((db) => db.exec(text));
    collect(0);
    const edits: (() => void)[] = [
      sql(`UPDATE header SET through_hash = 'sha256:${"f".repeat(64)}'`),
      // A header whose sequence is not the sequence of the event it names.
      sql("UPDATE header SET through_seq = through_seq - 1"),
      // A header naming the event before the one it runs through, under that event's own hash.
      edit((db) => {
        const header = db.prepare("SELECT through_seq FROM header").get() as {
          through_seq: number;
        };
        const before = rows[header.through_seq - 2]!;
        db.prepare("UPDATE header SET through_event_id = ?, through_hash = ?").run(
          before.eventId,
          before.eventHash,
        );
      }),
      sql("UPDATE header SET project_id = 'prj_otherfixture'"),
      sql("UPDATE header SET maximum_events = 10"),
      // A changed member its hash does not match.
      sql(
        "UPDATE members SET content = content || ' ' WHERE position = (SELECT MIN(position) FROM members)",
      ),
      // A member missing from the middle.
      sql("DELETE FROM members WHERE position = (SELECT MIN(position) FROM members) + 1"),
      // A newest member the store does not hold, under a hash that matches it.
      edit((db) => {
        const newest = db
          .prepare("SELECT position, content FROM members ORDER BY position DESC LIMIT 1")
          .get() as { position: number; content: string };
        const content = ` ${newest.content}`;
        db.prepare("UPDATE members SET content = ?, content_hash = ? WHERE position = ?").run(
          content,
          createHash("sha256").update(content).digest("hex"),
          newest.position,
        );
      }),
      () => {
        for (const suffix of ["", "-wal", "-shm"])
          rmSync(`${windowFile()}${suffix}`, { force: true });
        writeFileSync(windowFile(), "not a database, but long enough to look like a header.");
      },
      // A window of another build's shape: its tables would fail every write (Bora, #1837).
      sql("ALTER TABLE members DROP COLUMN content_hash; PRAGMA user_version = 99"),
      // A window written before its shape was kept, with this build's tables.
      sql("PRAGMA user_version = 0"),
    ];
    for (const [index, change] of edits.entries()) {
      change();
      append(rows, 3);
      expect(collect(index + 1)).toBeGreaterThan(0);
      // The newest-first read records the window again, so the next collection carries it.
      append(rows, 3);
      expect(collect(index + 1)).toBe(0);
    }
  });

  it("keeps the window's tables under one shape, which a change to them must change too (Bora, #1837)", () => {
    collectVerifiedExecutionWindow({
      events: counted(append([], 3)),
      maximumEvents: 50,
      maximumBytes: 64 * 1024 * 1024,
      anchorRoot: root,
      now: hours(1),
    });
    const db = new DatabaseSync(windowFile(), { readOnly: true });
    try {
      const { user_version: shape } = db.prepare("PRAGMA user_version").get() as {
        user_version: number;
      };
      const tables = db
        .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")
        .all()
        .map((row) => String((row as { sql: string }).sql).replace(/\s+/gu, " "))
        .join("\n");
      // Changed tables need a new WINDOW_SHAPE in execution-evidence-window-file.ts, then this pin.
      expect({ shape, tables: createHash("sha256").update(tables).digest("hex") }).toEqual({
        shape: 2,
        tables: "e38da84f40e887e6bc3f1c36a131ff9fbd2b8d39a93d8a794d48306444f0bbc9",
      });
    } finally {
      db.close();
    }
  });

  it("makes the tables of a window of another shape again in place, so a connection that has the file open keeps working (Bora, #1837)", () => {
    const rows = append([], 30);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    const collect = (hour: number) => {
      append(rows, 3);
      const events = counted(rows);
      const sources = collectVerifiedExecutionWindow({
        events,
        ...bounds,
        anchorRoot: root,
        now: hours(hour),
      });
      expect(sources).toEqual(collectVerifiedExecutionWindow({ events: counted(rows), ...bounds }));
      return events.reads.newest;
    };
    collect(1);
    // Another build's tables, under another shape, while another collection has the file open.
    const other = new DatabaseSync(windowFile());
    try {
      other.exec("ALTER TABLE members DROP COLUMN content_hash; PRAGMA user_version = 99");
      const file = statSync(windowFile()).ino;
      expect(collect(2)).toBeGreaterThan(0);
      // The file stayed: the open connection reads this build's tables and the window just written.
      expect(statSync(windowFile()).ino).toBe(file);
      const read = other.prepare("SELECT count(content_hash) AS n FROM members").get() as {
        n: number;
      };
      expect(Number(read.n)).toBeGreaterThan(0);
      expect(other.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    } finally {
      other.close();
    }
    expect(collect(3)).toBe(0);
  });

  it("throws the failure of making a window's tables again as itself, not as the old tables' missing column (pli_c599cbf9)", () => {
    const rows = append([], 30);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    const collect = (hour: number) => {
      append(rows, 3);
      const events = counted(rows);
      collectVerifiedExecutionWindow({ events, ...bounds, anchorRoot: root, now: hours(hour) });
      return events.reads.newest;
    };
    collect(1);
    const other = new DatabaseSync(windowFile());
    try {
      other.exec("ALTER TABLE members DROP COLUMN content_hash; PRAGMA user_version = 99");
    } finally {
      other.close();
    }
    // The step that makes the tables again fails once; a full disk or an I/O error would.
    const failure = new Error("the window's tables could not be made again");
    const exec = DatabaseSync.prototype.exec;
    const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql.includes("CREATE TABLE IF NOT EXISTS header")) throw failure;
      return exec.call(this, sql);
    });
    try {
      // Swallowed, the old tables stay and the write fails on their missing content_hash column.
      expect(() => collect(2)).toThrow(failure);
    } finally {
      spy.mockRestore();
    }
    // The failure rolled back, so the next collection makes the tables and carries the window after.
    expect(collect(3)).toBeGreaterThan(0);
    expect(collect(4)).toBe(0);
  });

  it("throws a window or anchor failure that says nothing about the window instead of reading newest first (pli_53a2e60e)", () => {
    const rows = append([], 300);
    const bounds = { maximumEvents: 50, maximumBytes: 64 * 1024 * 1024 };
    let hour = 0;
    const collect = () => {
      hour += 1;
      append(rows, 3);
      const events = counted(rows);
      collectVerifiedExecutionWindow({ events, ...bounds, anchorRoot: root, now: hours(hour) });
      return events.reads.newest;
    };
    const failing = (pattern: string, failure: Error) => {
      const prepare = DatabaseSync.prototype.prepare;
      return vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
        this: DatabaseSync,
        sql: string,
      ) {
        if (sql.includes(pattern)) throw failure;
        return prepare.call(this, sql);
      });
    };
    // A statement finalized under its rows, as Node 22.13 did, once passed as a newest-first read.
    const finalized = Object.assign(new Error("statement has been finalized"), {
      code: "ERR_INVALID_STATE",
    });
    collect();
    for (const pattern of ["FROM members ORDER BY position DESC", "INSERT INTO members"]) {
      const spy = failing(pattern, finalized);
      try {
        expect(collect).toThrow(finalized);
        const recent = () =>
          collectRecentExecutionEventSources({
            events: counted(rows),
            maximumEvents: 50,
            operationalFailures: "rethrow",
            anchorRoot: root,
            now: hours(hour),
          });
        expect(recent).toThrow(finalized);
        expect(() =>
          collectRecentExecutionEventSources({
            events: counted(rows),
            maximumEvents: 50,
            anchorRoot: root,
            now: hours(hour),
          }),
        ).toThrow(invalid);
      } finally {
        spy.mockRestore();
      }
      // The failed collection kept the window it read, so the next one carries it.
      expect(collect()).toBe(0);
    }
    for (const file of [windowFile(), anchorFile()]) {
      chmodSync(file, 0o000);
      try {
        expect(collect).toThrow(/unable to open|EACCES|permission denied/u);
      } finally {
        chmodSync(file, 0o600);
      }
      expect(collect()).toBe(0);
    }
    // An anchor write that fails throws too, here where its temporary file would go.
    const temporary = `${anchorFile()}.${process.pid}.tmp`;
    mkdirSync(temporary);
    try {
      expect(collect).toThrow(/EISDIR|illegal operation on a directory/u);
    } finally {
      rmSync(temporary, { recursive: true });
    }
    expect(collect()).toBe(0);
    // The write that replaces an unusable file throws its own failure, which says nothing about
    // the file it replaced (Bora, #1837).
    writeFileSync(windowFile(), "not a database, but long enough to look like a header.");
    const spy = failing("INSERT INTO members", finalized);
    try {
      expect(collect).toThrow(finalized);
    } finally {
      spy.mockRestore();
    }
    expect(collect()).toBeGreaterThan(0);
    expect(collect()).toBe(0);
  });
});
