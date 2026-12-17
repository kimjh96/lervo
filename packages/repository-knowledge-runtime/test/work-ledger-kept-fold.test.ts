import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EMPTY_WORK_LEDGER, type WorkLedger } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import {
  readWorkLedgerFoldFile,
  readWorkLedgerFoldNote,
  writeWorkLedgerFoldFile,
} from "../src/work-ledger-fold-file.js";
import {
  keepWorkLedgerFold,
  readWorkLedger,
  readWorkLedgerWithin,
  WorkLedgerRead,
} from "../src/work-ledger-read.js";

const PAGE = 500;
const FOLD = join("work-ledger", "fold.json");
/** The bound a fold file is read and kept within. */
const MAXIMUM_BYTES = 64 * 1024 * 1024;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    // A test may leave a folder it locked; open it again so it can be removed.
    const locked = join(directory, "work-ledger");
    if (existsSync(locked)) chmodSync(locked, 0o700);
    rmSync(directory, { recursive: true, force: true });
  }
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

it("keeps the fold when asked, however few events it read past the last (pli_d5b8519c)", () => {
  // `lervo upgrade` keeps it once per repository, so the first work command after an install
  // reads on from a fold the installed code made instead of from the store's first work event.
  const data = dataDirectory();
  expect(keepWorkLedgerFold(store(data, 0, []), new WorkLedgerRead())).toEqual({
    unkept: 0,
    fold: "no_events",
  });
  expect(keepWorkLedgerFold(store(data, 30, []), new WorkLedgerRead())).toEqual({
    unkept: 30,
    fold: "kept",
  });
  const listed: number[] = [];
  expect(keepWorkLedgerFold(store(data, 30, listed), new WorkLedgerRead())).toEqual({
    unkept: 0,
    fold: "current",
  });
  expect(listed).toEqual([30]);
  expect(readWorkLedgerFoldFile(data)?.seq).toBe(30);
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
  ).toBe("kept");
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
  ).toEqual({ reason: "unencodable", bytes: null, code: null });
  expect(readWorkLedgerFoldFile(data)).toBeNull();
  expect(readWorkLedgerFoldNote(data)).toEqual({
    reason: "unencodable",
    bytes: null,
    code: null,
    seq: 9,
  });
});

it.each([
  ["a file stands where its folder goes", "EEXIST"],
  ["its folder may not be written", "EACCES"],
])("reads to the end and notes why when %s (pli_690d21d3)", (_situation, code) => {
  // The cleanup of a failed write threw ENOTDIR or EACCES out of the read itself.
  const data = dataDirectory();
  if (code === "EEXIST") writeFileSync(join(data, "work-ledger"), "not a folder");
  else mkdirSync(join(data, "work-ledger"), { mode: 0o000 });
  const ledger = new WorkLedgerRead().of(store(data, 1_200, []));
  expect(ledger.nextNamed.size).toBe(1_200);
  expect(readWorkLedgerFoldNote(data)).toEqual({
    reason: "unwritable",
    bytes: null,
    code,
    seq: 1_200,
  });
  // Once the folder takes it, the fold is kept and the note goes.
  if (code === "EACCES") chmodSync(join(data, "work-ledger"), 0o700);
  rmSync(join(data, "work-ledger"), { recursive: true, force: true });
  new WorkLedgerRead().of(store(data, 1_200, []));
  expect(readWorkLedgerFoldFile(data)?.seq).toBe(1_200);
  expect(readWorkLedgerFoldNote(data)).toBeNull();
  expect(readdirSync(data).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("keeps no fold past its bound, and notes how large it was", () => {
  const data = dataDirectory();
  const ledger = {
    ...EMPTY_WORK_LEDGER,
    changedAt: new Map([["pli_a", "x".repeat(MAXIMUM_BYTES)]]),
  } as WorkLedger;
  const write = writeWorkLedgerFoldFile(data, {
    ledger,
    seq: 9,
    eventId: "evt_9",
    eventHash: "h_9",
  });
  expect(write).toMatchObject({ reason: "over_bound", code: null });
  const { bytes } = write as { bytes: number };
  expect(bytes).toBeGreaterThan(MAXIMUM_BYTES);
  expect(existsSync(join(data, FOLD))).toBe(false);
  expect(readWorkLedgerFoldNote(data)).toEqual({ reason: "over_bound", bytes, code: null, seq: 9 });
});

it("reads no kept fold past its bound", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200, []));
  const path = join(data, FOLD);
  const kept = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...kept, padding: "x".repeat(MAXIMUM_BYTES) }));
  expect(readWorkLedgerFoldFile(data)).toBeNull();
});

it("reads no kept fold through a symbolic link", () => {
  const kept = dataDirectory();
  new WorkLedgerRead().of(store(kept, 1_200, []));
  expect(readWorkLedgerFoldFile(kept)?.seq).toBe(1_200);
  const data = dataDirectory();
  mkdirSync(join(data, "work-ledger"));
  symlinkSync(join(kept, FOLD), join(data, FOLD));
  expect(readWorkLedgerFoldFile(data)).toBeNull();
});

it("keeps the fold of a read with a deadline once it has read to the end", async () => {
  const data = dataDirectory();
  const ledger = await readWorkLedgerWithin(
    store(data, 1_200, []),
    Number.POSITIVE_INFINITY,
    new WorkLedgerRead(),
  );
  expect(ledger?.nextNamed.size).toBe(1_200);
  expect(readWorkLedgerFoldFile(data)?.seq).toBe(1_200);
});
