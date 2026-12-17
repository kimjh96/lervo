import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EMPTY_WORK_LEDGER, type WorkLedger } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { readWorkLedgerFoldFile, writeWorkLedgerFoldFile } from "../src/work-ledger-fold-file.js";
import { readWorkLedger, WorkLedgerRead } from "../src/work-ledger-read.js";

const PAGE = 500;
const FOLD = join("work-ledger", "fold.json");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function dataDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "lervo-work-fold-"));
  directories.push(directory);
  return directory;
}

/**
 * A handle on a store of `count` work events in `data`, one session's named steps each, so the
 * folded ledger shows how many it read. `history` names the store's history: a store recreated with
 * another has other hashes. `listed` records each listing's start.
 */
function store(data: string, count: number, listed: number[], history = "h") {
  const event = (seq: number) => ({
    seq,
    eventId: `evt_${seq}`,
    eventHash: `${history}_${seq}`,
    type: "plan.work.next",
    payload: {
      agentId: "agt_juno",
      workspaceId: "wsp_room",
      next: [],
      itemId: null,
      providerSessionDigest: `sha256:${seq}`,
      occurredAt: "2026-12-17T00:00:00.000Z",
    },
  });
  return {
    paths: { data } as never,
    events: {
      latest: () => ({ seq: count }),
      get: (eventId: string) => {
        const seq = Number(eventId.slice("evt_".length));
        return seq <= count ? { seq, eventHash: `${history}_${seq}` } : null;
      },
      list: ({ afterSeq }: { afterSeq: number }) => {
        listed.push(afterSeq);
        const last = Math.min(afterSeq + PAGE, count);
        return Array.from({ length: Math.max(0, last - afterSeq) }, (_, i) =>
          event(afterSeq + i + 1),
        );
      },
    } as never,
  };
}

it("starts a new process's read from the fold the last one kept (pli_c7df2503)", () => {
  // Every `lervo work` command is a new process; on 2026-12-17 each folded the owner's 44,867 work
  // events again, 11 to 42 s of `lervo work next`.
  const data = dataDirectory();
  const listed: number[] = [];
  const first = new WorkLedgerRead().of(store(data, 1_200, listed));
  expect(listed).toEqual([0, 500, 1_000]);
  listed.length = 0;
  const next = new WorkLedgerRead().of(store(data, 1_230, listed));
  expect(listed).toEqual([1_200]);
  expect(next.nextNamed.size).toBe(1_230);
  expect([...next.nextNamed].slice(0, 1_200)).toEqual([...first.nextNamed]);
});

it("keeps no fold until a read has folded a page of events past the last", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, PAGE - 1, []));
  expect(readWorkLedgerFoldFile(data)).toBeNull();
  const read = new WorkLedgerRead();
  read.of(store(data, PAGE - 1, []));
  read.of(store(data, PAGE, []));
  expect(readWorkLedgerFoldFile(data)?.seq).toBe(PAGE);
});

it("reads everything again when the kept fold ends at an event the store no longer has", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200, []));
  const listed: number[] = [];
  const ledger = new WorkLedgerRead().of(store(data, 1_300, listed, "other"));
  expect(listed).toEqual([0, 500, 1_000]);
  expect(ledger.nextNamed.size).toBe(1_300);
  // The read that folded the new history keeps its own fold in place of the stale one.
  expect(readWorkLedgerFoldFile(data)?.eventHash).toBe("other_1300");
});

it("reads everything again from a store whose head is behind the kept fold", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200, []));
  const listed: number[] = [];
  expect(new WorkLedgerRead().of(store(data, 600, listed)).nextNamed.size).toBe(600);
  expect(listed).toEqual([0, 500]);
});

it("keeps nothing under the write lock or beside a store it may not write", () => {
  const data = dataDirectory();
  new WorkLedgerRead().ofUnderLock(store(data, 1_200, []));
  expect(readWorkLedgerFoldFile(data)).toBeNull();
  readWorkLedger({ ...store(data, 1_200, []), readOnly: true }, new WorkLedgerRead());
  expect(readWorkLedgerFoldFile(data)).toBeNull();
});

it("ignores a kept fold another code made or that does not parse", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200, []));
  const path = join(data, FOLD);
  const kept = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...kept, code: "sha256:another" }));
  expect(readWorkLedgerFoldFile(data)).toBeNull();
  const listed: number[] = [];
  new WorkLedgerRead().of(store(data, 1_200, listed));
  expect(listed[0]).toBe(0);
  writeFileSync(path, "{ not json");
  listed.length = 0;
  new WorkLedgerRead().of(store(data, 1_200, listed));
  expect(listed[0]).toBe(0);
});

it("ignores a kept ledger missing one of its fields", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200, []));
  const path = join(data, FOLD);
  const kept = JSON.parse(readFileSync(path, "utf8")) as { ledger: Record<string, unknown> };
  delete kept.ledger.forOwner;
  writeFileSync(path, JSON.stringify(kept));
  expect(readWorkLedgerFoldFile(data)).toBeNull();
});

it("keeps every Map and Set of a ledger as it was", () => {
  const data = dataDirectory();
  const ledger: WorkLedger = {
    ...EMPTY_WORK_LEDGER,
    forOwner: new Set(["pli_a"]),
    questions: new Set(["pli_b"]),
    changedAt: new Map([["pli_a", "2026-12-17T00:00:00.000Z"]]),
    changes: 7,
  };
  expect(
    writeWorkLedgerFoldFile(data, { ledger, seq: 9, eventId: "evt_9", eventHash: "h_9" }),
  ).toBe(true);
  expect(readWorkLedgerFoldFile(data)).toEqual({
    ledger,
    seq: 9,
    eventId: "evt_9",
    eventHash: "h_9",
  });
});

it("keeps no fold that holds a Map below the ledger's own fields, which the file would flatten", () => {
  const data = dataDirectory();
  const ledger = {
    ...EMPTY_WORK_LEDGER,
    records: new Map([["pli_a", { nested: new Map([["k", 1]]) }]]),
  } as unknown as WorkLedger;
  expect(
    writeWorkLedgerFoldFile(data, { ledger, seq: 9, eventId: "evt_9", eventHash: "h_9" }),
  ).toBe(false);
  expect(readWorkLedgerFoldFile(data)).toBeNull();
});
