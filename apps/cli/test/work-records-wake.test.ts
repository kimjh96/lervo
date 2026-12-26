import { describe, expect, it } from "vitest";

import { recordsWake, WorkEventHead } from "../src/work-records-watch.js";

/** What a reader throws for an event of a schema newer than it knows, as 0.95.1 did. */
class SchemaError extends Error {
  readonly code = "event_schema_unsupported";
  constructor(cause?: Error) {
    super("Event schema version 25 is not supported by this reader.", { cause });
    this.name = "EventStoreError";
  }
}

interface Row {
  readonly seq: number;
  readonly type: string;
}

/** An event store that reads its rows, or throws while `unreadable` is set. */
function store(rows: Row[]) {
  const state = { unreadable: false };
  const guard = () => {
    if (state.unreadable) throw new SchemaError(new SchemaError());
  };
  const events = {
    latest: () => {
      guard();
      return (rows.at(-1) ?? null) as never;
    },
    list: ({ afterSeq, types }: { afterSeq?: number; types?: readonly string[] }) => {
      guard();
      return rows
        .filter((row) => row.seq > (afterSeq ?? 0) && (types?.includes(row.type) ?? true))
        .slice(0, 1) as never;
    },
  };
  return { events, state };
}

describe("the core's wake on work records (pli_873e1cb3)", () => {
  it("survives an event it cannot read, logs why once, and wakes for what it missed", () => {
    const rows: Row[] = [{ seq: 1, type: "plan.work.changed" }];
    const { events, state } = store(rows);
    const lines: string[] = [];
    let woken = 0;
    const wake = recordsWake(
      new WorkEventHead(events),
      () => (woken += 1),
      (line) => lines.push(line),
    );

    // A newer CLI writes an event this core cannot read; before, this throw ended the process.
    rows.push({ seq: 2, type: "plan.work.changed" });
    state.unreadable = true;
    expect(() => wake()).not.toThrow();
    expect(() => wake()).not.toThrow();
    expect(lines).toEqual([
      "work_records_unreadable error=EventStoreError:event_schema_unsupported cause=EventStoreError:event_schema_unsupported",
    ]);
    expect(woken).toBe(0);

    // Once it reads again, the change it missed wakes it, and a later failure is logged again.
    state.unreadable = false;
    wake();
    expect(woken).toBe(1);
    state.unreadable = true;
    wake();
    expect(lines).toHaveLength(2);
  });

  it("wakes only for work events", () => {
    const rows: Row[] = [{ seq: 1, type: "terminal.turn.observed" }];
    const { events } = store(rows);
    let woken = 0;
    const wake = recordsWake(
      new WorkEventHead(events),
      () => (woken += 1),
      () => undefined,
    );
    rows.push({ seq: 2, type: "terminal.turn.observed" });
    wake();
    expect(woken).toBe(0);
    rows.push({ seq: 3, type: "plan.work.changed" });
    wake();
    expect(woken).toBe(1);
    wake();
    expect(woken).toBe(1);
  });
});

describe("where a repository's work events stand (ADR-0980)", () => {
  it("moves with each work event and with no other event", () => {
    const rows: Row[] = [{ seq: 7, type: "plan.work.changed" }];
    const head = new WorkEventHead(store(rows).events);
    const first = head.read();
    rows.push({ seq: 8, type: "terminal.turn.observed" });
    expect(head.read()).toBe(first);
    rows.push({ seq: 9, type: "plan.work.waiting" });
    const second = head.read();
    expect(second).toBeGreaterThan(first);
    expect(head.read()).toBe(second);
  });

  it("moves for a work event that came while it was read, and for one it could not read", () => {
    const rows: Row[] = [{ seq: 1, type: "plan.work.changed" }];
    const { events, state } = store(rows);
    let during: Row | null = null;
    const head = new WorkEventHead({
      latest: () => {
        const latest = events.latest();
        if (during !== null) rows.push(during);
        during = null;
        return latest;
      },
      list: events.list,
    });
    const first = head.read();
    // The work event comes right after the newest event was read, behind one that is no work event.
    rows.push({ seq: 2, type: "terminal.turn.observed" });
    during = { seq: 3, type: "plan.work.changed" };
    head.read();
    const second = head.read();
    expect(second).toBeGreaterThan(first);
    rows.push({ seq: 4, type: "plan.work.changed" });
    state.unreadable = true;
    expect(() => head.read()).toThrow("not supported");
    state.unreadable = false;
    expect(head.read()).toBeGreaterThan(second);
  });

  it("moves at the next read for a work event that came right after the list", () => {
    const rows: Row[] = [{ seq: 1, type: "plan.work.changed" }];
    const { events } = store(rows);
    let behind: Row | null = { seq: 3, type: "plan.work.changed" };
    const head = new WorkEventHead({
      latest: events.latest,
      list: (query) => {
        const listed = events.list(query ?? {});
        if (behind !== null) rows.push(behind);
        behind = null;
        return listed;
      },
    });
    rows.push({ seq: 2, type: "terminal.turn.observed" });
    const before = head.read();
    expect(head.read()).toBeGreaterThan(before);
  });

  it("moves past every work event the read held, not only the first of them", () => {
    const rows: Row[] = [{ seq: 1, type: "plan.work.changed" }];
    const { events } = store(rows);
    let during: Row[] = [];
    const head = new WorkEventHead({
      latest: () => {
        const latest = events.latest();
        rows.push(...during);
        during = [];
        return latest;
      },
      list: events.list,
    });
    // One work event comes between the two reads, and the next one after both.
    rows.push({ seq: 2, type: "terminal.turn.observed" });
    during = [{ seq: 3, type: "plan.work.changed" }];
    const first = head.read();
    rows.push({ seq: 4, type: "plan.work.changed" });
    expect(head.read()).toBeGreaterThan(first);
  });
});
