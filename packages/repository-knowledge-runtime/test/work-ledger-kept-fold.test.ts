import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

import {
  assignWork,
  dropWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  LayeredMap,
  OPEN_RECORDS,
  ownerWrote,
  MESSAGE_RECORD_LINK,
  PARENT_LINK,
  returnWork,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keptFoldCode } from "../src/kept-fold-file.js";
import { readWorkLedgerFoldNote } from "../src/work-ledger-fold-file.js";
import { KEPT_HEAD_READABLE_MS, WorkLedgerFoldRows } from "../src/work-ledger-fold-rows.js";
import {
  keepWorkLedgerFold,
  readWorkLedger,
  readWorkLedgerWithin,
  WorkLedgerRead,
} from "../src/work-ledger-read.js";

const PAGE = 500;
const FOLD_FILE = /^fold-[0-9a-f]{64}\.sqlite$/u;
/** Another code than this process's, as a bundle installed beside it has. */
const OTHER_CODE = { code: `sha256:${"0".repeat(64)}`, superseded: false };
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

/** The fold files in `data`'s fold folder, by name. */
function foldFiles(data: string): string[] {
  const folder = join(data, "work-ledger");
  return existsSync(folder) ? readdirSync(folder).filter((name) => FOLD_FILE.test(name)) : [];
}

/** The file this process's code keeps its fold in, once a read made it. */
function foldPath(data: string): string | null {
  const [file, ...more] = foldFiles(data);
  if (more.length > 0) throw new Error("More than one code kept a fold here.");
  return file === undefined ? null : join(data, "work-ledger", file);
}

/** The fold's database, as another process sees it. */
function folded(data: string): DatabaseSync {
  return new DatabaseSync(foldPath(data)!);
}

/** The event the newest kept head folds to, or `null`. */
function keptHead(data: string): { seq: number; eventHash: string } | null {
  if (foldPath(data) === null) return null;
  const database = folded(data);
  try {
    const row = database
      .prepare("SELECT seq, event_hash FROM fold_heads ORDER BY seq DESC LIMIT 1")
      .get() as { seq: number; event_hash: string } | undefined;
    return row === undefined ? null : { seq: row.seq, eventHash: row.event_hash };
  } finally {
    database.close();
  }
}

/**
 * A handle on a store holding `events` in `data`, or `count` of one session's named steps each.
 * `history` names the store's history: a store recreated with another has other hashes. `listed`
 * records each listing's start.
 */
function store(
  data: string,
  events: number | readonly WorkLedgerEvent[],
  listed: number[] = [],
  history = "h",
) {
  const count = typeof events === "number" ? events : events.length;
  const event = (seq: number) => ({
    seq,
    eventId: `evt_${seq}`,
    eventHash: `${history}_${seq}`,
    ...(typeof events === "number"
      ? {
          type: "plan.work.next",
          payload: {
            agentId: "agt_juno",
            workspaceId: "wsp_room",
            next: [],
            itemId: null,
            providerSessionDigest: `sha256:${seq}`,
            occurredAt: "2026-12-17T00:00:00.000Z",
          },
        }
      : events[seq - 1]!),
  });
  return {
    paths: { data } as never,
    events: {
      latest: () => (count === 0 ? null : { seq: count }),
      get: (eventId: string) => {
        const seq = Number(eventId.slice("evt_".length));
        return seq <= count ? { seq, eventHash: `${history}_${seq}` } : null;
      },
      list: ({ afterSeq, limit }: { afterSeq: number; limit: number }) => {
        listed.push(afterSeq);
        const last = Math.min(afterSeq + limit, count);
        return Array.from({ length: Math.max(0, last - afterSeq) }, (_, i) =>
          event(afterSeq + i + 1),
        );
      },
    } as never,
  };
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const AGENTS = ["yuna", "juno", "orin", "haru"].map(agent);

/** The work events of `moves` random owner messages, assignments, results, and drops. */
function history(seed: number, moves: number): WorkLedgerEvent[] {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const events: WorkLedgerEvent[] = [];
  let ledger = EMPTY_WORK_LEDGER;
  const apply = (move: WorkMove) => {
    if (!move.ok) return;
    events.push(...move.events);
    ledger = foldWorkLedger(move.events, ledger);
  };
  for (let n = 1; n <= moves; n += 1) {
    const itemId = `pli_${n.toString(16).padStart(24, "0")}`;
    const now = new Date(Date.parse("2026-12-18T00:00:00.000Z") + n * 1000).toISOString();
    const open = [...ledger.records.values()].filter((record) => record.state === "open");
    const roll = next();
    if (open.length === 0 || roll < 0.2)
      apply(
        ownerWrote(ledger, {
          agent: pick(AGENTS),
          itemId,
          title: "Owner message",
          startsTurn: true,
          now,
        }),
      );
    else if (roll < 0.55) {
      const parent = pick(open);
      apply(
        assignWork(ledger, {
          itemId,
          by: parent.worker as WorkAgent,
          to: pick(AGENTS),
          parentId: parent.itemId,
          title: `work ${n}`,
          doneWhen: "it is finished",
          after: [],
          now,
        }),
      );
    } else if (roll < 0.8) {
      const item = pick(open);
      apply(
        finishWork(ledger, {
          itemId: item.itemId,
          by: item.worker as WorkAgent,
          turnItemId: item.itemId,
          result: {
            commit: null,
            branch: null,
            verdict: n % 3 === 0 ? "problem" : null,
            messageDigest: null,
          },
          now,
        }),
      );
    } else if (roll < 0.9) {
      const item = pick(open);
      apply(returnWork(ledger, { itemId: item.itemId, by: item.worker as WorkAgent }));
    } else {
      const item = pick(open);
      apply(
        dropWork(ledger, {
          itemId: item.itemId,
          by: item.worker as WorkAgent,
          aside: next() < 0.5,
        }),
      );
    }
  }
  return events;
}

/** Every map and set of `ledger` in its order, and its count of changes. */
function contents(ledger: WorkLedger): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(ledger).map(([field, value]) => [
      field,
      typeof value === "number" ? value : [...(value as Map<string, unknown>).entries()],
    ]),
  );
}

describe("a fold kept as rows read by key (ADR-0826)", () => {
  it("reads as the fold in memory, whenever its heads were kept and pruned", () => {
    let [given, answered, said] = [0, 0, 0];
    for (const seed of [1, 2, 3, 4, 5]) {
      const data = dataDirectory();
      const events = history(seed, 400);
      const next = random(seed * 7);
      let now = 0;
      let at = 0;
      while (at < events.length) {
        at = Math.min(events.length, at + 1 + Math.floor(next() * 120));
        // Each process reads from the newest head, and some keep their own; an hour between some
        // keeps prunes every head but the newest.
        now += next() < 0.3 ? KEPT_HEAD_READABLE_MS + 1 : 1_000;
        const read = new WorkLedgerRead(() => now);
        const kept = store(data, events.slice(0, at));
        const ledger = next() < 0.5 ? read.keep(kept) && read.of(kept) : read.of(kept);
        const expected = foldWorkLedger(events.slice(0, at), EMPTY_WORK_LEDGER);
        expect(contents(ledger)).toEqual(contents(expected));
        given += expected.problemsGiven.size;
        answered += expected.answered.size;
        const open = [...expected.records].filter(([, record]) => record.state === "open");
        expect(ledger.records.indexed(OPEN_RECORDS)).toEqual(open);
        const parent = open[0]?.[1].parentId;
        if (parent != null)
          expect(ledger.records.linked(PARENT_LINK, parent)).toEqual(
            [...expected.records].filter(([, record]) => record.parentId === parent),
          );
        // The start of an ID names up to 16 records here, and the whole of it one.
        for (const digits of [1, 0])
          for (const name of [...expected.records.keys()]
            .filter((_id, place) => place % 40 === 0)
            .map((id) => id.slice(0, id.length - digits)))
            expect(ledger.records.prefixed(name)).toEqual(
              [...expected.records].filter(([itemId]) => itemId.startsWith(name)),
            );
        const messages = [...expected.messages];
        const written = messages.at(-1)?.[1].itemId;
        if (written !== undefined)
          expect(ledger.messages.linked(MESSAGE_RECORD_LINK, written)).toEqual(
            messages.filter(([, { itemId }]) => itemId === written),
          );
        said += messages.length;
      }
    }
    // Maps that stayed empty would read alike whether they were kept or not.
    expect(given).toBeGreaterThan(0);
    expect(answered).toBeGreaterThan(0);
    expect(said).toBeGreaterThan(0);
  });

  it("keeps one row per key at or below the oldest head still readable", () => {
    const data = dataDirectory();
    const events = history(11, 300);
    let now = 0;
    for (const at of [60, 120, 180, events.length]) {
      now += KEPT_HEAD_READABLE_MS + 1;
      new WorkLedgerRead(() => now).keep(store(data, events.slice(0, at)));
    }
    const database = folded(data);
    const heads = database.prepare("SELECT seq FROM fold_heads ORDER BY seq").all() as {
      seq: number;
    }[];
    // The head before the newest stays readable for an hour after the newest was kept.
    expect(heads.map(({ seq }) => seq)).toEqual([180, events.length]);
    const counted = database
      .prepare(
        "SELECT count(*) AS rows, count(DISTINCT map || ' ' || key) AS keys, sum(value IS NULL) AS removed FROM fold_entries WHERE seq <= ?",
      )
      .get(heads[0]!.seq) as { rows: number; keys: number; removed: number };
    database.close();
    expect(counted.rows).toBe(counted.keys);
    expect(counted.removed).toBe(0);
  });

  it("removes a key's removal once a head at or after it is the oldest still readable", () => {
    const data = dataDirectory();
    // Twenty agents each name work a turn left unbacked, and the next round of turns clears it.
    const events: WorkLedgerEvent[] = Array.from({ length: 300 }, (_, n) => ({
      type: "plan.work.unbacked",
      payload: {
        agentId: `agt_${n % 20}`,
        workspaceId: "wsp_room",
        named: Math.floor(n / 20) % 2 === 0 ? ["pli_named"] : [],
        itemId: null,
        providerSessionDigest: null,
      },
    }));
    let now = 0;
    // Heads kept a second apart stay readable together, so keys kept at one and removed at a later
    // one leave their removals as rows.
    for (let at = 15; at <= 240; at += 15) {
      now += 1_000;
      new WorkLedgerRead(() => now).keep(store(data, events.slice(0, at)));
    }
    const removals = (database: DatabaseSync, to: number) =>
      (
        database
          .prepare("SELECT count(*) AS n FROM fold_entries WHERE value IS NULL AND seq <= ?")
          .get(to) as { n: number }
      ).n;
    const before = folded(data);
    expect(removals(before, 240)).toBeGreaterThan(0);
    before.close();
    for (const at of [270, events.length]) {
      now += KEPT_HEAD_READABLE_MS + 1;
      new WorkLedgerRead(() => now).keep(store(data, events.slice(0, at)));
    }
    const database = folded(data);
    const [oldest] = database.prepare("SELECT seq FROM fold_heads ORDER BY seq").all() as {
      seq: number;
    }[];
    expect(oldest!.seq).toBe(270);
    expect(removals(database, oldest!.seq)).toBe(0);
    database.close();
    expect(contents(new WorkLedgerRead(() => now).of(store(data, events)))).toEqual(
      contents(foldWorkLedger(events, EMPTY_WORK_LEDGER)),
    );
  });

  it("looks up no row past the time its head is readable", () => {
    const data = dataDirectory();
    const events = history(12, 200);
    new WorkLedgerRead().keep(store(data, events));
    let now = 0;
    const ledger = new WorkLedgerRead(() => now).of(store(data, events));
    const [itemId] = [...foldWorkLedger(events, EMPTY_WORK_LEDGER).records.keys()];
    expect(ledger.records.get(itemId!)).toBeDefined();
    now = KEPT_HEAD_READABLE_MS + 1;
    expect(() => ledger.records.get(`${itemId!}x`)).toThrow(
      expect.objectContaining({ code: "work_ledger_fold_pruned" }),
    );
    // A read reads from the newest head again long before that.
    expect(
      new WorkLedgerRead(() => now).of(store(data, events)).records.get(itemId!),
    ).toBeDefined();
  });

  it("reads from the newest head again once its own has been read from for half that time", () => {
    const data = dataDirectory();
    const events = history(12, 200);
    new WorkLedgerRead().keep(store(data, events));
    let now = 0;
    const read = new WorkLedgerRead(() => now);
    const [first, second] = [...foldWorkLedger(events, EMPTY_WORK_LEDGER).records.keys()];
    expect(read.of(store(data, events)).records.get(first!)).toBeDefined();
    now = KEPT_HEAD_READABLE_MS + 1;
    // The same read, asked again, reads from the head anew instead of past its readable time.
    expect(read.of(store(data, events)).records.get(second!)).toBeDefined();
  });

  it("reads from the head another process kept since, and keeps only what is past it", () => {
    const data = dataDirectory();
    const events = history(13, 300);
    new WorkLedgerRead().keep(store(data, events.slice(0, 100)));
    const first = new WorkLedgerRead();
    const second = new WorkLedgerRead();
    first.of(store(data, events.slice(0, 100)));
    second.of(store(data, events.slice(0, 100)));
    expect(first.keep(store(data, events.slice(0, 200))).fold).toBe("kept");
    expect(second.keep(store(data, events)).fold).toBe("kept");
    expect(keptHead(data)?.seq).toBe(events.length);
    expect(contents(new WorkLedgerRead().of(store(data, events)))).toEqual(
      contents(foldWorkLedger(events, EMPTY_WORK_LEDGER)),
    );
  });

  it("notes a keep another process holds the database through as busy", () => {
    const data = dataDirectory();
    new WorkLedgerRead().keep(store(data, 30));
    const holder = folded(data);
    holder.exec("BEGIN IMMEDIATE");
    try {
      expect(new WorkLedgerRead().keep(store(data, 60)).fold).toEqual({
        reason: "busy",
        bytes: null,
        code: null,
      });
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(readWorkLedgerFoldNote(data)).toEqual({
      reason: "busy",
      bytes: null,
      code: null,
      seq: 60,
    });
  });

  it("notes a keep as busy when another process keeps a head again while it reads past the last", () => {
    const data = dataDirectory();
    const events = history(14, 300);
    new WorkLedgerRead().keep(store(data, events.slice(0, 100)));
    const read = new WorkLedgerRead();
    read.of(store(data, events.slice(0, 100)));
    new WorkLedgerRead().keep(store(data, events.slice(0, 150)));
    const all = store(data, events.slice(0, 200));
    const listed = all.events as unknown as { list: (query: unknown) => unknown };
    let keptAgain = false;
    const moving = {
      ...all,
      events: {
        ...listed,
        list: (query: { afterSeq: number; limit: number }) => {
          // The keep read from 150 after the head moved there; it moves once more while it reads.
          if (query.afterSeq === 150 && !keptAgain) {
            keptAgain = true;
            new WorkLedgerRead().keep(store(data, events.slice(0, 180)));
          }
          return listed.list(query);
        },
      } as never,
    };
    expect(read.keep(moving).fold).toEqual({ reason: "busy", bytes: null, code: null });
    expect(keptAgain).toBe(true);
    expect(keptHead(data)?.seq).toBe(180);
    expect(readWorkLedgerFoldNote(data)).toEqual({
      reason: "busy",
      bytes: null,
      code: null,
      seq: 200,
    });
  });

  it("leaves the rows at the last head when a keep fails partway, and keeps once it can (pli_690d21d3)", () => {
    const data = dataDirectory();
    const events = history(17, 200);
    new WorkLedgerRead().keep(store(data, events.slice(0, 100)));
    const rowsBefore = (database: DatabaseSync) =>
      (database.prepare("SELECT count(*) AS n FROM fold_entries").get() as { n: number }).n;
    const other = folded(data);
    const kept = rowsBefore(other);
    // The head is written after the keep's rows, so this fails it partway, as a full disk does.
    other.exec(
      "CREATE TRIGGER refuse_head BEFORE INSERT ON fold_heads BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    try {
      expect(new WorkLedgerRead().keep(store(data, events)).fold).toEqual({
        reason: "unwritable",
        bytes: null,
        code: expect.stringMatching(/^SQLITE_/u),
      });
      expect(rowsBefore(other)).toBe(kept);
      expect(keptHead(data)?.seq).toBe(100);
      expect(readWorkLedgerFoldNote(data)).toMatchObject({
        reason: "unwritable",
        seq: events.length,
      });
      expect(contents(new WorkLedgerRead().of(store(data, events)))).toEqual(
        contents(foldWorkLedger(events, EMPTY_WORK_LEDGER)),
      );
    } finally {
      other.exec("DROP TRIGGER refuse_head");
      other.close();
    }
    expect(new WorkLedgerRead().keep(store(data, events)).fold).toBe("kept");
    expect(keptHead(data)?.seq).toBe(events.length);
    expect(readWorkLedgerFoldNote(data)).toBeNull();
  });

  it("keeps no head that holds a value below the ledger's own fields JSON would flatten", () => {
    const data = dataDirectory();
    const records = (EMPTY_WORK_LEDGER.records as LayeredMap<unknown>).derive();
    records.set("pli_a", { nested: new Map([["k", 1]]) });
    const ledger = { ...EMPTY_WORK_LEDGER, records } as unknown as WorkLedger;
    const rows = WorkLedgerFoldRows.open(data, {
      readOnly: false,
      now: () => 0,
      code: OTHER_CODE,
    });
    if (!(rows instanceof WorkLedgerFoldRows)) throw new Error("The fold did not open.");
    expect(
      rows.keep(ledger, null, { seq: 9, eventId: "evt_9", eventHash: "h_9" }, () => true),
    ).toEqual({
      reason: "unencodable",
      bytes: null,
      code: null,
    });
    expect(keptHead(data)).toBeNull();
  });
});

it("starts a new process's read from the head the last one kept (pli_c7df2503)", () => {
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
  const data = dataDirectory();
  expect(keepWorkLedgerFold(store(data, 0), new WorkLedgerRead())).toEqual({
    unkept: 0,
    fold: "no_events",
  });
  expect(keepWorkLedgerFold(store(data, 30), new WorkLedgerRead())).toEqual({
    unkept: 30,
    fold: "kept",
  });
  const listed: number[] = [];
  expect(keepWorkLedgerFold(store(data, 30, listed), new WorkLedgerRead())).toEqual({
    unkept: 0,
    fold: "current",
  });
  expect(listed).toEqual([30]);
  expect(keptHead(data)?.seq).toBe(30);
});

it("keeps no head until a read has folded a page of events past the last", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, PAGE - 1));
  expect(keptHead(data)).toBeNull();
  const read = new WorkLedgerRead();
  read.of(store(data, PAGE - 1));
  read.of(store(data, PAGE));
  expect(keptHead(data)?.seq).toBe(PAGE);
});

it("reads everything again when the kept head ends at an event the store no longer has", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200));
  const listed: number[] = [];
  const ledger = new WorkLedgerRead().of(store(data, 1_300, listed, "other"));
  expect(listed).toEqual([0, 500, 1_000]);
  expect(ledger.nextNamed.size).toBe(1_300);
  // The read that folded the new history keeps its own rows in place of the stale ones.
  expect(keptHead(data)?.eventHash).toBe("other_1300");
  expect(new WorkLedgerRead().of(store(data, 1_300, [], "other")).nextNamed.size).toBe(1_300);
});

it("reads everything again from a store whose head is behind the kept head", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200));
  const listed: number[] = [];
  expect(new WorkLedgerRead().of(store(data, 600, listed)).nextNamed.size).toBe(600);
  expect(listed).toEqual([0, 500]);
});

it("keeps nothing under the write lock or beside a store it may not write", () => {
  const data = dataDirectory();
  new WorkLedgerRead().ofUnderLock(store(data, 1_200));
  expect(keptHead(data)).toBeNull();
  readWorkLedger({ ...store(data, 1_200), readOnly: true }, new WorkLedgerRead());
  expect(keptHead(data)).toBeNull();
});

it("keeps through a read that began on a store it could only read (pli_dfa45aad)", () => {
  // A context server shares one read per store between its handles. One whose first handle was
  // read-only kept its rows open for reading, so every later keep was refused as SQLITE_READONLY
  // and the owner was asked to make a writable folder writable.
  const data = dataDirectory();
  const events = history(21, 1_500);
  new WorkLedgerRead().keep(store(data, events.slice(0, 200)));
  const read = new WorkLedgerRead();
  const earlier = read.of({ ...store(data, events.slice(0, 200)), readOnly: true });
  expect(events.length).toBeGreaterThan(200 + PAGE);
  expect(contents(read.of(store(data, events)))).toEqual(
    contents(foldWorkLedger(events, EMPTY_WORK_LEDGER)),
  );
  expect(readWorkLedgerFoldNote(data)).toBeNull();
  expect(keptHead(data)?.seq).toBe(events.length);
  // A ledger given before the keep still looks its rows up.
  expect(contents(earlier)).toEqual(
    contents(foldWorkLedger(events.slice(0, 200), EMPTY_WORK_LEDGER)),
  );
});

it.each([
  { start: "rows open for reading", kept: true },
  { start: "no rows to open", kept: false },
])("opens the rows once for writing over many keeps, from $start (pli_ab4d59f6)", ({ kept }) => {
  const data = dataDirectory();
  const events = history(21, 1_500);
  if (kept) new WorkLedgerRead().keep(store(data, events.slice(0, 200)));
  const opened = vi.spyOn(WorkLedgerFoldRows, "open");
  try {
    const read = new WorkLedgerRead();
    read.of({ ...store(data, events.slice(0, 200)), readOnly: true });
    for (let count = 201; count <= 220; count++)
      expect(read.keep(store(data, events.slice(0, count))).fold).toBe("kept");
    expect(opened.mock.calls.map(([, options]) => options.readOnly)).toEqual([true, false]);
  } finally {
    opened.mockRestore();
  }
});

it("opens no more rows for keeps through a handle that may only read (pli_ab4d59f6)", () => {
  const data = dataDirectory();
  const events = history(21, 1_500);
  new WorkLedgerRead().keep(store(data, events.slice(0, 200)));
  const opened = vi.spyOn(WorkLedgerFoldRows, "open");
  try {
    const read = new WorkLedgerRead();
    for (let count = 201; count <= 220; count++)
      expect(
        read.keep({ ...store(data, events.slice(0, count)), readOnly: true }).fold,
      ).toMatchObject({ reason: "unwritable", code: "SQLITE_READONLY" });
    expect(opened).toHaveBeenCalledTimes(1);
  } finally {
    opened.mockRestore();
  }
  expect(keptHead(data)?.seq).toBe(200);
});

it("reads on from the rows it had when they may not be opened for writing", () => {
  const data = dataDirectory();
  const events = history(21, 1_500);
  new WorkLedgerRead().keep(store(data, events.slice(0, 200)));
  // Opening for writing removes a fold no code uses, which this folder refuses.
  const unused = join(data, "work-ledger", `fold-${"1".repeat(64)}.sqlite`);
  writeFileSync(unused, "");
  utimesSync(unused, 0, 0);
  let now = Date.now();
  const read = new WorkLedgerRead(() => now);
  read.of({ ...store(data, events.slice(0, 200)), readOnly: true });
  chmodSync(join(data, "work-ledger"), 0o500);
  read.of(store(data, events));
  expect(readWorkLedgerFoldNote(data)).toMatchObject({ reason: "unwritable", code: "EACCES" });
  // The next adoption still starts from the kept head, not from the store's first event.
  now += KEPT_HEAD_READABLE_MS;
  const listed: number[] = [];
  read.of({ ...store(data, events, listed), readOnly: true });
  expect(listed[0]).toBe(200);
  chmodSync(join(data, "work-ledger"), 0o700);
  expect(read.keep(store(data, events)).fold).toBe("kept");
  expect(readWorkLedgerFoldNote(data)).toBeNull();
});

it("reads from no head another code kept, and keeps its own in its place", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, 1_200));
  const database = folded(data);
  database.exec("UPDATE fold_meta SET value = 'sha256:another' WHERE name = 'code'");
  database.close();
  const listed: number[] = [];
  new WorkLedgerRead().of(store(data, 1_200, listed));
  expect(listed[0]).toBe(0);
  listed.length = 0;
  new WorkLedgerRead().of(store(data, 1_200, listed));
  expect(listed).toEqual([1_200]);
});

it("leaves the rows a read takes from when a read of other code keeps its own (pli_e601212c)", () => {
  // The CLI and the terminal hook runtime are two bundles of one release with two code identities.
  // A keep of the hooks' read replaced every row the CLI's fold had kept, so the core's ledger, read
  // by key from its head, held no called revision, and the core wrote each call reported again.
  const data = dataDirectory();
  const events = history(15, 300);
  const before = events.slice(0, 200);
  new WorkLedgerRead().keep(store(data, before));
  const ledger = new WorkLedgerRead().of(store(data, before));
  expect(new WorkLedgerRead(Date.now, () => OTHER_CODE).keep(store(data, events)).fold).toBe(
    "kept",
  );
  expect(contents(ledger)).toEqual(contents(foldWorkLedger(before, EMPTY_WORK_LEDGER)));
  // Each code reads on from the head it kept itself.
  const listed: number[] = [];
  new WorkLedgerRead().of(store(data, events, listed));
  expect(listed[0]).toBe(before.length);
  listed.length = 0;
  new WorkLedgerRead(Date.now, () => OTHER_CODE).of(store(data, events, listed));
  expect(listed).toEqual([events.length]);
});

describe("bundles built with their fold rules (ADR-1104)", () => {
  /** A read of another bundle file, built with the fold rules `rules`. */
  function readOfBundle(name: string, rules: string, now: () => number = Date.now): WorkLedgerRead {
    const directory = dataDirectory();
    const bundle = join(directory, name);
    writeFileSync(bundle, name);
    const modules = [pathToFileURL(bundle).href];
    return new WorkLedgerRead(now, () => keptFoldCode({ modules, rules }));
  }
  afterEach(() => vi.unstubAllGlobals());

  it("starts the hook's first read from the head the CLI kept at the install (pli_4ea20af8)", () => {
    // An install kept the CLI's fold only, so the first hook read every work event past its limit.
    const data = dataDirectory();
    const events = history(15, 300);
    expect(readOfBundle("bin.js", "sha256:a").keep(store(data, events.slice(0, 200))).fold).toBe(
      "kept",
    );
    vi.stubGlobal("__LERVO_WORK_LEDGER_FOLD_RULES__", "sha256:a");
    const listed: number[] = [];
    const ledger = new WorkLedgerRead().of(store(data, events, listed));
    expect(listed[0]).toBe(200);
    expect(contents(ledger)).toEqual(contents(foldWorkLedger(events, EMPTY_WORK_LEDGER)));
    expect(foldFiles(data)).toHaveLength(1);
  });

  it("reads from the start once a release changes the rules, and leaves the other fold", () => {
    const data = dataDirectory();
    const events = history(15, 300);
    readOfBundle("bin.js", "sha256:a").keep(store(data, events));
    const listed: number[] = [];
    readOfBundle("bin.js", "sha256:b").keep(store(data, events, listed));
    expect(listed[0]).toBe(0);
    expect(foldFiles(data)).toHaveLength(2);
    listed.length = 0;
    readOfBundle("bin.js", "sha256:a").of(store(data, events, listed));
    expect(listed).toEqual([events.length]);
  });

  it("holds a read's rows while the other bundle keeps past it, and each keeps on the other", () => {
    // pli_e601212c: with two identities in one file, a keep of the hooks emptied the core's ledger.
    const data = dataDirectory();
    const events = history(15, 300);
    let now = Date.parse("2026-12-29T09:00:00.000Z");
    const core = readOfBundle("bin.js", "sha256:a", () => now);
    const hook = readOfBundle("terminal-hook.js", "sha256:a", () => now);
    core.keep(store(data, events.slice(0, 100)));
    const held = core.of(store(data, events.slice(0, 100)));
    for (const [read, end] of [
      [hook, 160],
      [core, 220],
      [hook, 300],
    ] as const) {
      now += KEPT_HEAD_READABLE_MS / 4;
      expect(read.keep(store(data, events.slice(0, end))).fold).toBe("kept");
      expect(contents(read.of(store(data, events.slice(0, end))))).toEqual(
        contents(foldWorkLedger(events.slice(0, end), EMPTY_WORK_LEDGER)),
      );
    }
    expect(contents(held)).toEqual(
      contents(foldWorkLedger(events.slice(0, 100), EMPTY_WORK_LEDGER)),
    );
    expect(foldFiles(data)).toHaveLength(1);
  });
});

it("removes another code's fold file once nothing has written it for a day", () => {
  const data = dataDirectory();
  const folder = join(data, "work-ledger");
  mkdirSync(folder);
  const now = Date.parse("2026-12-18T06:00:00.000Z");
  const written = (name: string, hoursAgo: number) => {
    const path = join(folder, name);
    writeFileSync(path, "");
    const at = (now - hoursAgo * 60 * 60 * 1000) / 1000;
    utimesSync(path, at, at);
  };
  // The file every code shared before, with a log written since its last checkpoint.
  written("fold.sqlite", 30);
  written("fold.sqlite-wal", 25);
  written(`fold-${"1".repeat(64)}.sqlite`, 25);
  written(`fold-${"2".repeat(64)}.sqlite`, 30);
  written(`fold-${"2".repeat(64)}.sqlite-wal`, 23);
  written("fold-notes.sqlite", 30);
  new WorkLedgerRead(() => now).of(store(data, PAGE - 1));
  const left = readdirSync(folder);
  for (const removed of ["fold.sqlite", "fold.sqlite-wal", `fold-${"1".repeat(64)}.sqlite`])
    expect(left).not.toContain(removed);
  // A file written within the day stays, and so does a file of no code's name.
  expect(left).toEqual(
    expect.arrayContaining([
      `fold-${"2".repeat(64)}.sqlite`,
      `fold-${"2".repeat(64)}.sqlite-wal`,
      "fold-notes.sqlite",
    ]),
  );
  // This code's own file beside them. Its name hashes where the modules sit on disk, so it may
  // start like the kept file of the other code; only that exact name is set aside.
  expect(foldFiles(data).filter((name) => name !== `fold-${"2".repeat(64)}.sqlite`)).toHaveLength(
    1,
  );
});

it("removes no fold file a process holds, and a read whose file went folds again from the store", () => {
  // Bora's review of #1783: a hook's open removed the fold of a long-lived core that had only read
  // it for a day, and the core's next keep was `unencodable` and every read after it threw.
  const data = dataDirectory();
  const events = history(15, 300);
  const held = new WorkLedgerRead();
  expect(held.keep(store(data, events.slice(0, 200))).fold).toBe("kept");
  const path = foldPath(data)!;
  const aged = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
  const age = () => {
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(path + suffix)) utimesSync(path + suffix, aged, aged);
  };
  age();
  new WorkLedgerRead(Date.now, () => OTHER_CODE).of(store(data, events));
  expect(existsSync(path)).toBe(true);
  // A file removed anyway, as one opened between the check and the removal is, is folded again.
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  expect(held.keep(store(data, events.slice(0, 251))).fold).toBe("kept");
  expect(contents(held.of(store(data, events.slice(0, 251))))).toEqual(
    contents(foldWorkLedger(events.slice(0, 251), EMPTY_WORK_LEDGER)),
  );
  const kept = new DatabaseSync(path);
  expect(kept.prepare("SELECT max(seq) AS seq FROM fold_heads").get()).toEqual({ seq: 251 });
  kept.close();
});

it("makes the database again when the one beside the store is not one", () => {
  const data = dataDirectory();
  new WorkLedgerRead().of(store(data, PAGE - 1));
  writeFileSync(foldPath(data)!, "not a database, and longer than a database header is".repeat(4));
  expect(new WorkLedgerRead().of(store(data, 1_200)).nextNamed.size).toBe(1_200);
  expect(keptHead(data)?.seq).toBe(1_200);
});

it("keeps into the file at the fold's path, never one removed while this process held it open", () => {
  // SQLite writes on to a removed file it holds open, so a keep there said kept while no process
  // could read it, and `lervo upgrade` named the step applied.
  const data = dataDirectory();
  const read = new WorkLedgerRead();
  read.of(store(data, 1_200));
  rmSync(join(data, "work-ledger"), { recursive: true });
  expect(keepWorkLedgerFold(store(data, 1_230), read).fold).toBe("kept");
  expect(keptHead(data)?.seq).toBe(1_230);
  const listed: number[] = [];
  expect(new WorkLedgerRead().of(store(data, 1_230, listed)).nextNamed.size).toBe(1_230);
  expect(listed).toEqual([1_230]);
});

it("removes the whole-ledger file the rows replaced", () => {
  const data = dataDirectory();
  mkdirSync(join(data, "work-ledger"));
  writeFileSync(join(data, "work-ledger", "fold.json"), "{}");
  new WorkLedgerRead().of(store(data, 1_200));
  expect(readdirSync(join(data, "work-ledger")).filter((name) => name.endsWith(".json"))).toEqual(
    [],
  );
});

it.each([
  ["a file stands where its folder goes", "EEXIST"],
  ["its folder may not be written", "SQLITE_CANTOPEN"],
  ["its folder is a symbolic link", "ENOTDIR"],
])("reads to the end and notes why when %s (pli_690d21d3)", (situation, code) => {
  const data = dataDirectory();
  if (code === "EEXIST") writeFileSync(join(data, "work-ledger"), "not a folder");
  else if (code === "ENOTDIR") symlinkSync(dataDirectory(), join(data, "work-ledger"));
  else mkdirSync(join(data, "work-ledger"), { mode: 0o000 });
  const ledger = new WorkLedgerRead().of(store(data, 1_200));
  expect(ledger.nextNamed.size, situation).toBe(1_200);
  expect(readWorkLedgerFoldNote(data)).toEqual({
    reason: "unwritable",
    bytes: null,
    code,
    seq: 1_200,
  });
  // Once the folder takes it, the head is kept and the note goes.
  if (code === "SQLITE_CANTOPEN") chmodSync(join(data, "work-ledger"), 0o700);
  rmSync(join(data, "work-ledger"), { recursive: true, force: true });
  new WorkLedgerRead().of(store(data, 1_200));
  expect(keptHead(data)?.seq).toBe(1_200);
  expect(readWorkLedgerFoldNote(data)).toBeNull();
});

it("keeps the head of a read with a deadline once it has read to the end", async () => {
  const data = dataDirectory();
  const ledger = await readWorkLedgerWithin(
    store(data, 1_200),
    Number.POSITIVE_INFINITY,
    new WorkLedgerRead(),
  );
  expect(ledger?.nextNamed.size).toBe(1_200);
  expect(keptHead(data)?.seq).toBe(1_200);
});
