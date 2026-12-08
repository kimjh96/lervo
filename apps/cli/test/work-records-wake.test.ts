import { describe, expect, it } from "vitest";

import { recordsWake } from "../src/work-link-resident.js";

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
      events,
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
      events,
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
