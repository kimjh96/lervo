// pli_2ca233a9, ADR-0826: `lervo work list`, `lervo work next`, and a move read a ledger kept as
// rows by key, through its kept indexes and links. Rows here hold a fold made in memory, and a
// whole read of any map throws, so a command that reads every record ever made fails.
import {
  askWork,
  assignWork,
  CHANGED_AT_SHAPE,
  CHANGED_ORDER_SHAPE,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  handWait,
  nameNext,
  OWNER,
  ownerHoldsWork,
  ownerWrote,
  RECORD_SHAPE,
  returnWork,
  sameParty,
  WAIT_SHAPE,
  WORK_LEDGER_MAPS,
  WORK_LEDGER_SETS,
  workLedgerChanges,
  workChangedElsewhere,
  workLedgerOver,
  type KeptLedgerRows,
  type KeptMapRows,
  type KeptRow,
  type LayerShape,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { workClosedSince } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { conversationWorkFinished } from "../src/conversation-work.js";
import { ownWork } from "../src/work-own-records.js";

const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const JUNO = agent("juno");
const ORIN = agent("orin");
const NOEL = agent("noel");

const itemId = (n: number): string => `pli_${n.toString(16).padStart(24, "0")}`;
const at = (n: number): string =>
  new Date(Date.parse("2026-12-18T00:00:00.000Z") + n * 1000).toISOString();

function applied(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(`The move was refused: ${JSON.stringify(move)}`);
  return foldWorkLedger(move.events, ledger);
}

const AGENTS = [JUNO, ORIN, NOEL];
/** Who the owner's `n`th message reaches, and the two it gives work to. */
const partiesOf = (n: number): readonly [WorkAgent, WorkAgent, WorkAgent] => [
  AGENTS[n % 3]!,
  AGENTS[(n + 1) % 3]!,
  AGENTS[(n + 2) % 3]!,
];

/**
 * A history of `count` owner messages, each to one agent who gives work to the other two, all of it
 * finished but the newest three, one per agent: an owner's message joins its agent's open one.
 */
function history(count: number): WorkLedger {
  let ledger = EMPTY_WORK_LEDGER;
  for (let n = 0; n < count; n += 1) {
    const base = n * 10 + 1;
    const message = itemId(base);
    const [lead, first, second] = partiesOf(n);
    ledger = applied(
      ledger,
      ownerWrote(ledger, {
        agent: lead,
        itemId: message,
        title: "Owner message",
        startsTurn: true,
        now: at(base),
      }),
    );
    for (const [offset, to] of [
      [1, first],
      [2, second],
    ] as const)
      ledger = applied(
        ledger,
        assignWork(ledger, {
          itemId: itemId(base + offset),
          by: lead,
          to,
          parentId: message,
          title: `work ${base + offset}`,
          doneWhen: "it is finished",
          after: [],
          now: at(base + offset),
        }),
      );
    if (n >= count - 3) continue;
    for (const [offset, by] of [
      [1, first],
      [2, second],
    ] as const)
      ledger = applied(
        ledger,
        finishWork(ledger, {
          itemId: itemId(base + offset),
          by,
          turnItemId: itemId(base + offset),
          result: { commit: null, branch: null, verdict: null, messageDigest: null },
          now: at(base + offset + 3),
        }),
      );
    ledger = applied(
      ledger,
      finishWork(ledger, {
        itemId: message,
        by: lead,
        turnItemId: message,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: at(base + 6),
      }),
    );
  }
  return ledger;
}

function shapeOf(name: string): LayerShape<unknown> {
  if (name === "records") return RECORD_SHAPE as LayerShape<unknown>;
  if (name === "waits") return WAIT_SHAPE as LayerShape<unknown>;
  if (name === "changedAt") return CHANGED_AT_SHAPE as LayerShape<unknown>;
  if (name === "changedOrder") return CHANGED_ORDER_SHAPE as LayerShape<unknown>;
  return { indexes: {}, links: {} };
}

/** The rows `ledger` holds, as a keep would; `rows()` throws, and every lookup is counted. */
function keptRows(ledger: WorkLedger, looked: { count: number }): KeptLedgerRows {
  const rowsOf = (name: string): KeptMapRows<unknown> => {
    const field = (
      ledger as unknown as Record<string, ReadonlyMap<string, unknown> | ReadonlySet<string>>
    )[name]!;
    const entries: [string, unknown][] =
      "get" in field
        ? [...(field as ReadonlyMap<string, unknown>).entries()]
        : [...(field as ReadonlySet<string>)].map((key) => [key, true]);
    const rows = new Map<string, KeptRow<unknown>>(
      entries.map(([key, value], position) => [key, { key, value, position }]),
    );
    const shape = shapeOf(name);
    return {
      size: rows.size,
      nextPosition: rows.size,
      get: (key) => {
        looked.count += 1;
        return rows.get(key);
      },
      rows: () => {
        throw new Error(`A whole read of the kept ${name}.`);
      },
      members: (index) =>
        entries.filter(([, value]) => shape.indexes[index]!(value)).map(([key]) => key),
      linked: (link, target) =>
        entries.filter(([, value]) => shape.links[link]!(value) === target).map(([key]) => key),
      linkedFrom: (link, from) =>
        entries
          .map(([key, value]) => [key, shape.links[link]!(value)] as const)
          .filter(([, target]) => target !== null && target >= from)
          .toSorted(([, left], [, right]) => left!.localeCompare(right!))
          .map(([key]) => key),
      prefixed: (prefix) => [...rows.keys()].filter((key) => key.startsWith(prefix)),
    };
  };
  return { changes: ledger.changes, map: rowsOf };
}

describe("work commands over a ledger kept as rows (pli_2ca233a9)", () => {
  const COUNT = 200;
  const folded = history(COUNT);
  const newest = (COUNT - 1) * 10 + 1;
  const [lead, first] = partiesOf(COUNT - 1);

  it("lists each agent's work from the kept indexes and links, reading no whole map", () => {
    const looked = { count: 0 };
    const kept = workLedgerOver(keptRows(folded, looked));
    for (const each of [JUNO, ORIN, NOEL])
      expect(ownWork(kept, each)).toEqual(ownWork(folded, each));
    // A list costs the open records and what links them, not the 600 records ever made.
    expect(looked.count).toBeLessThan(100);
  });

  it("names next steps and folds moves on it as on the fold in memory", () => {
    const looked = { count: 0 };
    let kept = workLedgerOver(keptRows(folded, looked));
    let memory = folded;
    const moves: ((ledger: WorkLedger) => WorkMove)[] = [
      (ledger) =>
        nameNext(ledger, {
          agent: lead,
          next: [itemId(newest + 1)],
          itemId: itemId(newest),
          providerSessionDigest: null,
        }),
      (ledger) =>
        handWait(ledger, {
          itemId: itemId(newest),
          agent: lead,
          on: "time",
          now: at(newest + 20),
          until: at(newest + 3_600),
        }),
      (ledger) =>
        finishWork(ledger, {
          itemId: itemId(newest + 1),
          by: first,
          turnItemId: itemId(newest + 1),
          result: { commit: null, branch: null, verdict: null, messageDigest: null },
          now: at(newest + 30),
        }),
      (ledger) => returnWork(ledger, { itemId: itemId(newest + 1), by: lead }),
      (ledger) =>
        assignWork(ledger, {
          itemId: itemId(newest + 9),
          by: lead,
          to: first,
          parentId: itemId(newest),
          title: "one more",
          doneWhen: "it is finished",
          after: [],
          now: at(newest + 40),
        }),
    ];
    for (const move of moves) {
      const there = move(kept);
      expect(there).toEqual(move(memory));
      kept = applied(kept, there);
      memory = applied(memory, there);
    }
    for (const each of [JUNO, ORIN, NOEL])
      expect(ownWork(kept, each)).toEqual(ownWork(memory, each));
    // After a move, `lervo work` notes each finished sub-conversation (noteFinishedConversations).
    for (const workspaceId of ["wsp_room", "wsp_other"])
      expect(conversationWorkFinished(kept, workspaceId, "wsp_above")).toBe(
        conversationWorkFinished(memory, workspaceId, "wsp_above"),
      );
    // What a keep writes follows the moves, not the rows.
    const changed = workLedgerChanges(kept).maps.reduce((sum, map) => sum + map.changed.length, 0);
    expect(changed).toBeLessThan(60);
    expect(looked.count).toBeLessThan(300);
  });

  it("tells a session what changed elsewhere, and a turn what closed since, from the kept links", () => {
    const looked = { count: 0 };
    const kept = workLedgerOver(keptRows(folded, looked));
    const since = at(newest - 40);
    /** The value `read` gives over the kept rows, as over the fold in memory, and its lookups. */
    const costOf = <T>(read: (ledger: WorkLedger) => T): number => {
      looked.count = 0;
      expect(read(kept)).toEqual(read(folded));
      return looked.count;
    };
    const costs: number[] = [];
    for (const each of [JUNO, ORIN, NOEL]) {
      for (const from of [{ after: folded.changes - 30 }, { since }])
        costs.push(
          costOf((ledger) => workChangedElsewhere(ledger, { agent: each, turnItemId: null, from })),
        );
      const read = (record: WorkRecord) => sameParty(record.requester, each);
      costs.push(costOf((ledger) => workClosedSince(ledger, read, since)));
    }
    expect(workClosedSince(folded, () => true, since).length).toBeGreaterThan(0);
    // Each costs the records changed since, about 30 of them, not the 600 records ever made.
    expect(Math.max(...costs)).toBeLessThan(100);
  });

  it("tells whether the owner holds work from the open records, as each prompt asks", () => {
    const looked = { count: 0 };
    const asked = applied(
      folded,
      askWork(folded, { itemId: itemId(newest + 1), by: first, to: OWNER }),
    );
    for (const [ledger, holds] of [
      [folded, false],
      [asked, true],
    ] as const) {
      looked.count = 0;
      expect(ownerHoldsWork(workLedgerOver(keptRows(ledger, looked)))).toBe(holds);
      expect(ownerHoldsWork(ledger)).toBe(holds);
      // It costs the open records, not the 600 records ever made.
      expect(looked.count).toBeLessThan(20);
    }
  });

  it("covers every map and set of the ledger", () => {
    const fields = Object.keys(EMPTY_WORK_LEDGER).filter((field) => field !== "changes");
    expect([...WORK_LEDGER_MAPS, ...WORK_LEDGER_SETS].sort()).toEqual(fields.sort());
  });
});
