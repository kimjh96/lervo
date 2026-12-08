import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { computeEventHash } from "@lervo/event-contract";
import type { EventEnvelope } from "@lervo/schemas";
import type { ListEventsOptions } from "@lervo/storage-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  EXECUTION_EVIDENCE_ANCHOR_PATH,
  type ExecutionEvidenceAnchor,
} from "../src/execution-evidence-anchor.js";
import { collectExecutionEventSourcePages } from "../src/paged-execution-event-source.js";
import { collectRecentExecutionEventSources } from "../src/recent-execution-event-source.js";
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
