import { workCircle } from "../src/work-record-circle.js";
import { describe, expect, it } from "vitest";

import { OWNER, partyKey, sameParty, type WorkAgent, type WorkRecord } from "../src/work-record.js";
import { childrenOf, waitingFor, withAncestors, workEnded } from "../src/work-record-links.js";
import { recordWait } from "../src/work-record-wait-of.js";
import { agent, haru, juno, orin, Room, yuna } from "./work-record-fixture.js";

/** ADR-0700, test 3: random commands never lose work, double its owner, or close a circle. */
const AGENTS = [yuna, juno, orin, haru, agent("juno", "wsp_other")];
const ENDINGS = ["normal", "normal", "normal", "failed", "cut_off", "stopped", "limited"] as const;
const LATER = "2026-12-03T00:00:00.000Z";

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

interface Turn {
  readonly agent: WorkAgent;
  readonly itemId: string;
  readonly shown: { itemId: string; revision: number }[];
}

class Simulation {
  readonly room = new Room();
  readonly turns: Turn[] = [];
  private commits = 0;
  private readonly left = new Set<string>();
  /** Work given out under a record that had ended: its giver waits for it alone. */
  readonly followUps = new Set<string>();

  constructor(private readonly next: () => number) {}

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }
  private records(): WorkRecord[] {
    return [...this.room.ledger.records.values()];
  }
  /** Only links between records, results, and results sent back, by whoever may. */
  link(): void {
    const any = this.records();
    const item = this.pick(any);
    switch (Math.floor(this.next() * 4)) {
      case 0:
        this.room.done(item.worker, item.itemId);
        break;
      case 1:
        if (item.requester.kind === "agent") this.room.send(item.requester, item.itemId);
        break;
      default:
        // A new agent each time, so links are as deep as they can be.
        this.room.assign(
          item.worker,
          agent(`n${any.length}`),
          item.itemId,
          "work",
          this.next() < 0.6 ? [this.pick(any).itemId] : [],
        );
    }
  }
  /** An agent that is gone does nothing more; the owner does not write to it either. */
  here(party: WorkAgent): boolean {
    return !this.left.has(partyKey(party));
  }
  ownerWrites(to: WorkAgent): void {
    if (!this.here(to)) return;
    const busy = this.turns.find((turn) => sameParty(turn.agent, to));
    const root = this.records().find(
      (item) =>
        item.state === "open" && item.requester.kind === "owner" && sameParty(item.worker, to),
    );
    const own = busy !== undefined && busy.itemId === root?.itemId;
    const itemId = this.room.owner(to, busy === undefined || own);
    if (busy === undefined) this.turns.push({ agent: to, itemId, shown: this.room.shown(itemId) });
  }
  /** Starts the pending calls, one turn for an agent's conversation at a time. */
  deliver(now = "2026-12-02T10:00:00.000Z"): number {
    let started = 0;
    for (const call of this.room.pending(now)) {
      if (this.turns.some((turn) => sameParty(turn.agent, call.agent))) continue;
      this.room.deliver(call);
      this.turns.push({ ...call, shown: this.room.shown(call.itemId) });
      started += 1;
    }
    return started;
  }
  act(): void {
    const ended = new Set(
      this.records()
        .filter((item) => workEnded(item))
        .map(({ itemId }) => itemId),
    );
    const known = new Set(this.room.ledger.records.keys());
    this.move();
    for (const item of this.records())
      if (!known.has(item.itemId) && ended.has(item.parentId ?? ""))
        this.followUps.add(item.itemId);
  }
  private move(): void {
    const turn = this.pick(this.turns);
    const any = this.records();
    const target = this.next() < 0.7 ? turn.itemId : this.pick(any).itemId;
    const commit = (this.commits += 1).toString(16).padStart(40, "0");
    const to = this.pick(AGENTS);
    switch (Math.floor(this.next() * 7)) {
      case 0:
        if (this.next() < 0.3) this.room.reviewMove(turn.agent, to, turn.itemId, target);
        this.room.assign(
          turn.agent,
          to,
          turn.itemId,
          "work",
          this.next() < 0.6 ? [this.pick(any).itemId, this.pick(any).itemId] : [],
        );
        break;
      case 1:
        this.room.done(
          turn.agent,
          target,
          this.next() < 0.5 ? commit : null,
          this.pick([null, "approve", "problem"]),
          turn.itemId,
        );
        break;
      case 2:
        this.room.ask(turn.agent, target, to);
        break;
      case 3:
        if (this.next() < 0.5) this.room.send(turn.agent, target);
        else this.room.answeredByOwner(turn.agent, target, turn.itemId);
        break;
      case 4:
        this.room.hand(turn.agent, target, to);
        break;
      case 5:
        if (this.next() < 0.3) this.room.drop(turn.agent, target, this.next() < 0.5);
        break;
      default: {
        const rare = this.next();
        if (rare < 0.1) this.goes(this.pick(AGENTS));
        else if (rare < 0.2) this.stops(this.pick(AGENTS));
      }
    }
  }
  private stops(party: WorkAgent): void {
    this.room.stop(party);
    this.drop(party);
  }
  private goes(party: WorkAgent): void {
    this.room.gone(party, yuna);
    this.left.add(partyKey(party));
    this.drop(party);
  }
  private drop(party: WorkAgent): void {
    for (let at = this.turns.length - 1; at >= 0; at -= 1)
      if (sameParty(this.turns[at]!.agent, party)) this.turns.splice(at, 1);
  }
  end(idle = false): void {
    const at = Math.floor(this.next() * this.turns.length);
    const [turn] = this.turns.splice(at, 1);
    const kind = idle ? "normal" : this.pick(ENDINGS);
    this.room.end(turn!.agent, turn!.itemId, {
      shown: turn!.shown,
      changedFiles: !idle && this.next() < 0.2,
      ending: kind === "limited" ? { kind, until: LATER } : { kind },
    });
  }
  /** Open records never lead back to themselves, also through a result that may be sent back. */
  acyclic(): void {
    const { records } = this.room.ledger;
    const done = new Set<string>();
    const visit = (itemId: string, path: ReadonlySet<string>): void => {
      if (path.has(itemId)) throw new Error(`a circle: ${[...path, itemId].join(" ")}`);
      const item = records.get(itemId);
      if (item?.state !== "open" || done.has(itemId)) return;
      const next = new Set([...path, itemId]);
      for (const id of item.after) visit(id, next);
      for (const child of childrenOf(this.room.ledger, itemId)) visit(child.itemId, next);
      done.add(itemId);
    };
    for (const itemId of records.keys()) visit(itemId, new Set());
  }
  check(): void {
    this.acyclic();
    for (const record of this.records()) {
      if (record.state !== "open") continue;
      expect(withAncestors(this.room.ledger, record).length).toBeLessThan(100);
      for (const waits of waitingFor(this.room.ledger, record))
        expect(workCircle(this.room.ledger, record.itemId, waits.itemId)).toBeNull();
      // Nothing is called for, or goes to, an agent that is gone.
      if (record.with.kind === "agent") expect(this.here(record.with)).toBe(true);
    }
  }
  /** With nothing pending and no turn running, every open record leads to the owner. */
  lost(): WorkRecord[] {
    const seen = new Set<string>();
    const leads = (record: WorkRecord | undefined): boolean => {
      if (record === undefined || record.state !== "open") return false;
      if (record.with.kind === "owner") return true;
      if (seen.has(record.itemId)) return false;
      seen.add(record.itemId);
      const waits = sameParty(record.with, record.worker)
        ? waitingFor(this.room.ledger, record).some(leads)
        : false;
      // A result is shown to its requester with the record it belongs to.
      const shown =
        record.result !== null && leads(this.room.ledger.records.get(record.parentId ?? ""));
      // Work given to a stopped agent waits for the owner's word in that conversation.
      const held =
        record.with.kind === "agent" &&
        this.room.ledger.holds.get(partyKey(record.with))?.reason === "stopped";
      // Work an agent gave out after finishing its record calls that agent on itself.
      const own =
        workEnded(this.room.ledger.records.get(record.parentId ?? "")) &&
        record.requester.kind === "agent" &&
        sameParty(record.with, record.requester);
      // A result only its holder can move on, by opening a review, reaches the owner's list after a
      // day as `waiting_too_long` (ADR-0737), and so does the record it is under.
      const ledger = this.room.ledger;
      const parked = (item: WorkRecord) => recordWait(ledger, item) === "approval";
      const waitsForHolder =
        parked(record) ||
        childrenOf(ledger, record.itemId).some(
          (child) => child.state === "open" && child.result !== null && parked(child),
        );
      return waits || shown || held || own || waitsForHolder;
    };
    return this.records().filter((record) => {
      seen.clear();
      return record.state === "open" && !leads(record);
    });
  }
}

/** One agent that answers every turn with the same command and brings nothing new. */
const STUBBORN = ["hand", "ask", "ask_owner", "send", "done", "problem", "nothing"] as const;
type Stubborn = (typeof STUBBORN)[number];

class StubbornRoom {
  readonly room = new Room();
  private turns = 0;

  constructor(private readonly does: ReadonlyMap<string, Stubborn>) {}

  /** Runs turns until nothing is called any more; how many there were. */
  run(): number {
    const root = this.room.owner(yuna);
    const first = this.room.given(yuna, juno, root);
    const second = this.room.given(juno, orin, first);
    this.room.given(orin, haru, second);
    this.turn(yuna, root);
    for (;;) {
      const calls = this.room.pending();
      if (calls.length === 0) return this.turns;
      for (const call of calls) {
        this.room.deliver(call);
        this.turn(call.agent, call.itemId);
      }
      if (this.turns > 400) throw new Error(`${JSON.stringify([...this.does])} never ends`);
    }
  }
  private turn(by: WorkAgent, itemId: string): void {
    this.turns += 1;
    const shown = this.room.shown(itemId);
    const other = [haru, orin, juno, yuna].find((party) => !sameParty(party, by))!;
    for (const id of [itemId, ...shown.map((item) => item.itemId)])
      switch (this.does.get(partyKey(by))) {
        case "hand":
          for (const to of [haru, orin, juno, other]) if (this.room.hand(by, id, to).ok) break;
          break;
        case "ask":
          for (const to of [orin, juno, yuna]) if (this.room.ask(by, id, to).ok) break;
          break;
        case "ask_owner":
          this.room.ask(by, id, OWNER);
          break;
        case "send":
          this.room.send(by, id);
          break;
        case "done":
        case "problem":
          this.room.done(
            by,
            id,
            null,
            this.does.get(partyKey(by)) === "done" ? null : "problem",
            itemId,
          );
          break;
        default:
      }
    this.room.end(by, itemId, { shown });
  }
}

describe("links between records (ADR-0700)", () => {
  it("never form a circle, also through results that are sent back", () => {
    for (let seed = 1; seed <= 4_000; seed += 1) {
      const world = new Simulation(random(seed));
      world.room.owner(yuna);
      for (let step = 0; step < 40; step += 1) world.link();
      world.acyclic();
    }
  }, 120_000);
});

describe("agents that repeat themselves (ADR-0700)", () => {
  it("come to rest, whatever each of the four repeats", () => {
    for (const a of STUBBORN)
      for (const b of STUBBORN)
        for (const c of STUBBORN)
          for (const d of STUBBORN)
            new StubbornRoom(
              new Map([
                [partyKey(yuna), a],
                [partyKey(juno), b],
                [partyKey(orin), c],
                [partyKey(haru), d],
              ]),
            ).run();
  }, 120_000);
});

describe("random commands (ADR-0700)", () => {
  it("keeps every open record with somebody, over 10,000 sequences", () => {
    for (let seed = 1; seed <= 10_000; seed += 1) {
      const next = random(seed);
      const world = new Simulation(next);
      world.ownerWrites(yuna);
      for (let step = 0; step < 60; step += 1) {
        if (next() < 0.1) world.ownerWrites(AGENTS[Math.floor(next() * AGENTS.length)]!);
        world.deliver();
        if (world.turns.length === 0) continue;
        if (next() < 0.7) world.act();
        else world.end();
      }
      world.check();
      // From here nobody does anything more: the calls must come to an end by themselves.
      let turns = 0;
      while (world.deliver(LATER) > 0 || world.turns.length > 0) {
        while (world.turns.length > 0) world.end(true);
        turns += 1;
        if (turns > 200) throw new Error(`seed ${seed} never comes to rest`);
      }
      const lost = world.lost();
      if (lost.length > 0) throw new Error(`seed ${seed} lost ${JSON.stringify(lost[0], null, 1)}`);
      for (const record of world.room.ledger.records.values())
        if (record.state !== "open")
          for (const child of childrenOf(world.room.ledger, record.itemId))
            if (
              child.state === "open" &&
              !workEnded(child) &&
              record.state === "done" &&
              !world.followUps.has(child.itemId)
            )
              throw new Error(`seed ${seed}: ${record.itemId} is done over open ${child.itemId}`);
    }
  }, 120_000);
});
