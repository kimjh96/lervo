import { describe, expect, it } from "vitest";

import {
  childrenOf,
  sameParty,
  waitingFor,
  withAncestors,
  workCircle,
  workEnded,
  type WorkAgent,
  type WorkRecord,
} from "../src/work-record.js";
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

  constructor(private readonly next: () => number) {}

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }
  private records(): WorkRecord[] {
    return [...this.room.ledger.records.values()];
  }
  ownerWrites(to: WorkAgent): void {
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
    const turn = this.pick(this.turns);
    const any = this.records();
    const target = this.next() < 0.7 ? turn.itemId : this.pick(any).itemId;
    const commit = (this.commits += 1).toString(16).padStart(40, "0");
    const to = this.pick(AGENTS);
    switch (Math.floor(this.next() * 7)) {
      case 0:
        this.room.assign(
          turn.agent,
          to,
          turn.itemId,
          "work",
          this.next() < 0.3 ? [this.pick(any).itemId] : [],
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
        this.room.send(turn.agent, target);
        break;
      case 4:
        this.room.hand(turn.agent, target, to);
        break;
      case 5:
        if (this.next() < 0.3) this.room.drop(turn.agent, target, this.next() < 0.5);
        break;
      default:
        if (this.next() < 0.05) this.goes(this.pick(AGENTS));
    }
  }
  private goes(party: WorkAgent): void {
    this.room.gone(party, yuna);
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
  check(): void {
    for (const record of this.records()) {
      if (record.state !== "open") continue;
      expect(withAncestors(this.room.ledger, record).length).toBeLessThan(100);
      for (const waits of waitingFor(this.room.ledger, record))
        expect(workCircle(this.room.ledger, record.itemId, waits.itemId)).toBeNull();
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
      const held = [...this.room.ledger.holds.values()].some(
        (hold) =>
          hold.reason === "stopped" &&
          record.with.kind === "agent" &&
          hold.agentId === record.with.agentId &&
          hold.workspaceId === record.with.workspaceId,
      );
      return waits || shown || held;
    };
    return this.records().filter((record) => {
      seen.clear();
      return record.state === "open" && !leads(record);
    });
  }
}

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
            if (child.state === "open" && !workEnded(child) && record.state === "done")
              throw new Error(`seed ${seed}: ${record.itemId} is done over open ${child.itemId}`);
    }
  }, 120_000);
});
