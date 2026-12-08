import {
  askWork,
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  LERVO,
  lervoAsks,
  OWNER,
  ownerWrote,
  returnWork,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import type { EventEnvelope } from "@lervo/schemas";
import { advertisedCoreRequestNames } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { workOf, workRequestOf } from "../src/work-read.js";

const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: `wsp_${name.padEnd(24, "0")}`,
});
const id = (n: number) => `pli_${String(n).padStart(24, "0")}`;

/** The repository's events as the store keeps them, in order, each with its time. */
class Store {
  ledger: WorkLedger = EMPTY_WORK_LEDGER;
  readonly envelopes: EventEnvelope[] = [];
  apply(move: WorkMove, occurredAt: string): void {
    if (!move.ok) throw new Error(move.code);
    this.ledger = foldWorkLedger(move.events, this.ledger);
    for (const event of move.events)
      this.envelopes.push({
        seq: this.envelopes.length + 1,
        eventId: `evt_${this.envelopes.length + 1}`,
        eventHash: `sha256:${this.envelopes.length + 1}`,
        type: event.type,
        occurredAt,
        payload: { ...event.payload, occurredAt },
      } as unknown as EventEnvelope);
  }
  readonly events = {
    latest: () => this.envelopes.at(-1) ?? null,
    get: (eventId: string) => this.envelopes.find((event) => event.eventId === eventId) ?? null,
    list: ({
      afterSeq = 0,
      limit = 500,
      types,
    }: {
      afterSeq?: number;
      limit?: number;
      types?: readonly string[];
    }) =>
      this.envelopes
        .filter((event) => event.seq > afterSeq && (types?.includes(event.type) ?? true))
        .slice(0, limit),
    listNewestFirst: ({
      types,
      beforeSeq,
      limit = 500,
    }: {
      types: readonly string[];
      beforeSeq?: number;
      limit?: number;
    }) =>
      this.envelopes
        .filter(
          (event) =>
            types.includes(event.type) && (beforeSeq === undefined || event.seq < beforeSeq),
        )
        .reverse()
        .slice(0, limit),
  };
}

function assigned(store: Store, by: string, to: string, n: number, at: string, reviews?: string) {
  store.apply(
    assignWork(store.ledger, {
      itemId: id(n),
      by: agent(by),
      to: agent(to),
      parentId: null,
      title: `Work ${n}`,
      doneWhen: "it is finished",
      after: [],
      now: at,
      ...(reviews === undefined ? {} : { reviews }),
    }),
    at,
  );
}

const read = (store: Store, n: number, from: string, to: string, at: string) =>
  workOf(store as never, { itemId: id(n), from: `agt_${from}`, to: `agt_${to}`, at });

describe("the work a backed name went with (work.read)", () => {
  it("names new work and its finishing condition, open with the agent it went to", () => {
    const store = new Store();
    assigned(store, "mira", "eren", 1, "2026-12-03T10:00:00.000Z");
    expect(read(store, 1, "mira", "eren", "2026-12-03T10:00:05.000Z")).toEqual({
      itemId: id(1),
      fromAgentId: "agt_mira",
      toAgentId: "agt_eren",
      title: "Work 1",
      doneWhen: "it is finished",
      kind: "new_work",
      commit: null,
      status: "open",
      statusAgentId: "agt_eren",
      statusCommit: null,
    });
  });

  it("names a result by the change of the mentioning turn, and follows the record after it", () => {
    const store = new Store();
    assigned(store, "mira", "eren", 1, "2026-12-03T10:00:00.000Z");
    store.apply(
      finishWork(store.ledger, {
        itemId: id(1),
        by: agent("eren"),
        turnItemId: id(1),
        result: { commit: "e9048110a", branch: null, verdict: null, messageDigest: null },
        now: "2026-12-03T11:00:00.000Z",
      }),
      "2026-12-03T11:00:00.000Z",
    );
    const result = read(store, 1, "eren", "mira", "2026-12-03T11:00:02.000Z");
    expect(result).toMatchObject({
      kind: "done",
      commit: "e9048110a",
      doneWhen: null,
      status: "waits",
      statusAgentId: "agt_mira",
    });
    // The assigning turn's name still reads as new work, now with Mira for her answer.
    expect(read(store, 1, "mira", "eren", "2026-12-03T10:00:05.000Z")).toMatchObject({
      kind: "new_work",
      status: "open",
      statusAgentId: "agt_mira",
    });
  });

  it("sees a record written after the store was already read twice", () => {
    // The kept read folds only what is new; a record added between reads must still appear.
    const store = new Store();
    assigned(store, "mira", "eren", 1, "2026-12-03T10:00:00.000Z");
    read(store, 1, "mira", "eren", "2026-12-03T10:00:05.000Z");
    read(store, 1, "mira", "eren", "2026-12-03T10:00:06.000Z");
    assigned(store, "mira", "noel", 2, "2026-12-03T10:01:00.000Z");
    expect(read(store, 2, "mira", "noel", "2026-12-03T10:01:05.000Z")).toMatchObject({
      itemId: id(2),
      kind: "new_work",
      toAgentId: "agt_noel",
    });
  });

  it("says nothing of a record it cannot find, and does not guess a change it cannot find", () => {
    const store = new Store();
    assigned(store, "mira", "eren", 1, "2026-12-03T10:00:00.000Z");
    expect(read(store, 2, "mira", "eren", "2026-12-03T10:00:05.000Z")).toBeNull();
    expect(read(store, 1, "mira", "eren", "2026-12-03T09:00:00.000Z")).toMatchObject({
      kind: "other",
      doneWhen: null,
    });
  });

  it("reads work the owner gave by the change that created it, not by the owner's later message", () => {
    // `- agt_eren` on a Next line: the owner's message made the record, and a later one joined it.
    const store = new Store();
    // Each message has its own ID; the second joins the record the first made, as an `added` change.
    const message = (n: number, at: string) =>
      store.apply(
        ownerWrote(store.ledger, {
          agent: agent("eren"),
          itemId: id(n),
          title: "Owner message",
          startsTurn: true,
          now: at,
        }),
        at,
      );
    message(1, "2026-12-08T10:00:00.000Z");
    message(2, "2026-12-08T10:05:00.000Z");
    expect(store.ledger.records.get(id(1))?.revision).toBe(2);
    expect(store.ledger.records.has(id(2))).toBe(false);
    const work = workOf(store as never, {
      itemId: id(1),
      from: null,
      to: "agt_eren",
      at: "2026-12-08T10:06:00.000Z",
    });
    expect(work).toEqual({
      itemId: id(1),
      fromAgentId: null,
      toAgentId: "agt_eren",
      title: "Owner message",
      doneWhen: "The owner's message is answered and what it asks for is done.",
      kind: "new_work",
      commit: null,
      status: "open",
      statusAgentId: "agt_eren",
      statusCommit: null,
    });
  });

  it("names a person who holds the work as null, and the work as waiting for them", () => {
    // `agt_mira -` on a Next line: Mira gave the work, and Eren's question took it to the owner.
    const store = new Store();
    assigned(store, "mira", "eren", 1, "2026-12-08T10:00:00.000Z");
    store.apply(
      askWork(store.ledger, { itemId: id(1), by: agent("eren"), to: OWNER }),
      "2026-12-08T10:10:00.000Z",
    );
    expect(store.ledger.records.get(id(1))?.with).toEqual(OWNER);
    expect(
      workOf(store as never, {
        itemId: id(1),
        from: "agt_mira",
        to: null,
        at: "2026-12-08T10:11:00.000Z",
      }),
    ).toMatchObject({
      fromAgentId: "agt_mira",
      toAgentId: null,
      kind: "new_work",
      doneWhen: "it is finished",
      status: "open",
      statusAgentId: null,
    });
    // Eren's question, read for the owner it went to, waits for that person.
    expect(
      workOf(store as never, {
        itemId: id(1),
        from: "agt_eren",
        to: null,
        at: "2026-12-08T10:11:00.000Z",
      }),
    ).toMatchObject({ kind: "question", status: "waits", statusAgentId: null });
  });

  it("names a result the owner held as taken once the owner's delegate sent it back", () => {
    // Mira sent Eren's result back twice with nothing new, so it went up to the owner (ADR-0765);
    // then Yuna, for the owner, returned it to Eren.
    const store = new Store();
    assigned(store, "mira", "eren", 1, "2026-12-08T10:00:00.000Z");
    for (const minute of [10, 30]) {
      const at = `2026-12-08T10:${minute}:00.000Z`;
      store.apply(
        finishWork(store.ledger, {
          itemId: id(1),
          by: agent("eren"),
          turnItemId: id(1),
          result: { commit: "e9048110a", branch: null, verdict: null, messageDigest: null },
          now: at,
        }),
        at,
      );
      store.apply(returnWork(store.ledger, { itemId: id(1), by: agent("mira") }), at);
    }
    expect(store.ledger.records.get(id(1))?.with).toEqual(OWNER);
    const result = { itemId: id(1), from: "agt_eren", to: null, at: "2026-12-08T10:30:00.000Z" };
    expect(workOf(store as never, result)).toMatchObject({
      kind: "done",
      status: "waits",
      statusAgentId: null,
    });
    store.apply(
      returnWork(store.ledger, { itemId: id(1), by: agent("yuna"), ownerDelegate: true }),
      "2026-12-08T10:40:00.000Z",
    );
    // Open again, with Eren: the owner no longer holds the result, so it is not waiting for them.
    expect(store.ledger.records.get(id(1))).toMatchObject({ state: "open", with: agent("eren") });
    expect(workOf(store as never, result)).toMatchObject({
      kind: "done",
      status: "taken",
      statusAgentId: null,
    });
  });

  it("never reads work one of Lervo's checks gave or holds as the person's (pli_ea026e37)", () => {
    const store = new Store();
    store.apply(
      lervoAsks(store.ledger, {
        itemId: id(1),
        to: agent("orin"),
        title: "Fix the way out that let memory grow",
        doneWhen: "The next week does not grow",
        now: "2026-12-08T10:00:00.000Z",
        since: "2026-12-08T00:00:00.000Z",
      }),
      "2026-12-08T10:00:00.000Z",
    );
    // Lervo, not the person, made the record: a read for the person names no change of it.
    expect(
      workOf(store as never, {
        itemId: id(1),
        from: null,
        to: "agt_orin",
        at: "2026-12-08T10:01:00.000Z",
      }),
    ).toMatchObject({ kind: "other", doneWhen: null, status: "waits", statusAgentId: "agt_orin" });
    // Orin's result waits for Lervo's check, which is not the person's move.
    store.apply(
      finishWork(store.ledger, {
        itemId: id(1),
        by: agent("orin"),
        turnItemId: id(1),
        result: { commit: "e9048110a", branch: null, verdict: null, messageDigest: null },
        now: "2026-12-08T10:10:00.000Z",
      }),
      "2026-12-08T10:10:00.000Z",
    );
    expect(store.ledger.records.get(id(1))).toMatchObject({ state: "open", with: LERVO });
    expect(
      workOf(store as never, {
        itemId: id(1),
        from: "agt_orin",
        to: null,
        at: "2026-12-08T10:11:00.000Z",
      }),
    ).toMatchObject({ kind: "done", status: "taken", statusAgentId: null });
  });

  it("reads work an agent gave as taken, not open with the person, once a question took it to Lervo", () => {
    const store = new Store();
    store.apply(
      lervoAsks(store.ledger, {
        itemId: id(1),
        to: agent("orin"),
        title: "Fix the way out that let memory grow",
        doneWhen: "The next week does not grow",
        now: "2026-12-08T10:00:00.000Z",
        since: "2026-12-08T00:00:00.000Z",
      }),
      "2026-12-08T10:00:00.000Z",
    );
    store.apply(
      assignWork(store.ledger, {
        itemId: id(2),
        by: agent("orin"),
        to: agent("eren"),
        parentId: id(1),
        title: "Work 2",
        doneWhen: "it is finished",
        after: [],
        now: "2026-12-08T10:05:00.000Z",
      }),
      "2026-12-08T10:05:00.000Z",
    );
    store.apply(
      askWork(store.ledger, { itemId: id(2), by: agent("eren"), to: LERVO }),
      "2026-12-08T10:10:00.000Z",
    );
    expect(store.ledger.records.get(id(2))?.with).toEqual(LERVO);
    expect(read(store, 2, "orin", "eren", "2026-12-08T10:11:00.000Z")).toMatchObject({
      kind: "new_work",
      status: "taken",
      statusAgentId: null,
    });
  });

  it("takes null as a person in the arguments, and never a missing or unknown party", () => {
    const base = {
      workspaceId: `wsp_${"a".repeat(24)}`,
      itemId: id(1),
      at: "2026-12-08T10:00:00.000Z",
    };
    expect(workRequestOf({ ...base, fromAgentId: null, toAgentId: "agt_eren" })).toEqual({
      ...base,
      from: null,
      to: "agt_eren",
    });
    expect(workRequestOf({ ...base, fromAgentId: "agt_mira", toAgentId: null })).toMatchObject({
      from: "agt_mira",
      to: null,
    });
    expect(workRequestOf({ ...base, toAgentId: "agt_eren" })).toBeNull();
    expect(workRequestOf({ ...base, fromAgentId: "person", toAgentId: "agt_eren" })).toBeNull();
    expect(workRequestOf({ ...base, fromAgentId: "agt_mira", toAgentId: undefined })).toBeNull();
    // An interface asks for a person only of a core that says it reads one.
    expect(advertisedCoreRequestNames).toContain("work.read_people");
  });
});
