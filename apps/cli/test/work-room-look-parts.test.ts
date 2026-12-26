import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handWait,
  heldWait,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { WorkRoom, type WorkRoomPorts } from "../src/work-room.js";
import type { WorkLook } from "../src/work-look-cost.js";
import { type WorkTurnEndCost, workTurnEndLine } from "../src/work-turn-end-cost.js";

/**
 * pli_8dca1c5b: a turn's end waited for a whole look at every repository. A look now runs in parts,
 * two for each repository, and anything may come between two of them (ADR-0873).
 */
const START = "2026-12-22T09:00:00.000Z";
const NONE = { running: [], unknown: [] };
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const contextOf = (name: string): RoomContext => ({
  workspaceId: "wsp_room",
  projectId: "prj_one",
  repositoryRoot: "/a",
  provider: "claude",
  agentId: `agt_${name}`,
  leadAgentId: "agt_yuna",
  team: [] as unknown as RoomContext["team"],
  sessions: new Map([
    ["agt_haru", "session-haru"],
    ["agt_bora", "session-bora"],
  ]),
});

/** Two repositories: "/a" has work for Haru, and "/b" work for Bora. */
class Host {
  readonly ledgers = new Map<string, WorkLedger>([
    ["/a", EMPTY_WORK_LEDGER],
    ["/b", EMPTY_WORK_LEDGER],
  ]);
  readonly locked = new Set<string>();
  readonly running = new Set<string>();
  readonly looks: WorkLook[] = [];
  readonly ends: WorkTurnEndCost[] = [];
  /** The sessions whose digest was read, in order. */
  readonly digests: string[] = [];
  /** What one write costs on this host's clock, and how many writes fail. */
  moveMs = 0;
  failing = 0;
  ms = Date.parse(START);
  private next = 1;
  readonly room = new WorkRoom({
    roots: async () => [...this.ledgers.keys()],
    ledger: async (root) => {
      if (this.locked.has(root)) throw new Error("unreadable");
      return this.ledgers.get(root)!;
    },
    landedFollows: async () => new Map(),
    unreadable: () => undefined,
    move: async (root, decide, digest = null) => {
      this.ms += this.moveMs;
      if (this.failing > 0) {
        this.failing -= 1;
        throw new Error("the store cannot be written");
      }
      const move = decide(this.ledgers.get(root)!);
      if (move.ok)
        this.fold(
          root,
          move.events.map((event) =>
            event.type === "plan.work.called"
              ? { ...event, payload: { ...event.payload, providerSessionDigest: digest } }
              : event,
          ),
        );
      return move;
    },
    contextOf: async () => contextOf("yuna"),
    opening: async () => null,
    runs: (sessionId) => this.running.has(sessionId),
    judging: () => false,
    stopUnsaved: () => false,
    handsOut: () => true,
    changedFiles: async () => false,
    lastMessage: async () => null,
    mentioned: () => undefined,
    unrecorded: () => undefined,
    newItemId: () => id(this.next++),
    landed: async () => ({ landed: new Map(), misses: new Map() }),
    joinFailure: () => null,
    sessionDigest: async (sessionId) => {
      this.digests.push(sessionId);
      return `sha256:${Buffer.from(sessionId).toString("hex").padEnd(64, "0")}`;
    },
    looked: (look) => this.looks.push(look),
    turnEndTimed: (cost) => this.ends.push(cost),
    now: () => new Date(this.ms).toISOString(),
  } satisfies WorkRoomPorts);

  private fold(root: string, events: Parameters<typeof foldWorkLedger>[0]): void {
    this.ledgers.set(root, foldWorkLedger(events, this.ledgers.get(root)!));
  }

  assign(root: string, to: string): string {
    const itemId = id(this.next++);
    const move = assignWork(this.ledgers.get(root)!, {
      itemId,
      by: agent("yuna"),
      to: agent(to),
      parentId: null,
      title: `work ${itemId}`,
      doneWhen: "it is finished",
      after: [],
      now: START,
    });
    if (!move.ok) throw new Error(move.code);
    this.fold(root, move.events);
    return itemId;
  }

  /** Haru's work in "/a", handed a wait until `until`. */
  waiting(until: string): string {
    const itemId = this.assign("/a", "haru");
    const move = handWait(this.ledgers.get("/a")!, {
      itemId,
      agent: agent("haru"),
      on: "time",
      now: START,
      until,
    });
    if (!move.ok) throw new Error(move.code);
    this.fold("/a", move.events);
    return itemId;
  }

  waits(itemId: string): boolean {
    return heldWait(this.ledgers.get("/a")!, itemId) !== null;
  }

  /** The call's turn was written to its session and runs. */
  async deliver(call: RoomDelivery): Promise<void> {
    this.running.add(call.sessionId!);
    await this.room.began(contextOf("haru"), call.sessionId!, call.deliveryId);
  }
  calledAgain(root: string, itemId: string): boolean {
    return this.ledgers.get(root)!.records.get(itemId)!.again === true;
  }
}

const agents = (calls: readonly RoomDelivery[]) => calls.map(({ agentId }) => agentId);

describe("a look in parts (ADR-0873)", () => {
  it("runs two parts for each repository, and gives a call in the part that found it", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    host.assign("/b", "bora");
    const look = host.room.look();
    const parts = [await look.next(), await look.next(), await look.next(), await look.next()];
    expect(parts.map(({ calls }) => agents(calls))).toEqual([[], ["agt_haru"], [], ["agt_bora"]]);
    expect(parts.map(({ over }) => over !== null)).toEqual([false, false, false, true]);
    expect(host.looks).toMatchObject([{ repositories: 2, held: 0, given: 2 }]);
  });

  it("decides calls on the records as they are after what came between its parts", async () => {
    const host = new Host();
    const look = host.room.look();
    expect((await look.next()).calls).toEqual([]);
    host.assign("/a", "haru");
    expect(agents((await look.next()).calls)).toEqual(["agt_haru"]);
  });

  it("holds only the repository whose cut-off turns are not settled, and tries it again", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    host.assign("/b", "bora");
    host.locked.add("/b");
    await host.room.cutOff(NONE);
    expect(agents(await host.room.due())).toEqual(["agt_haru"]);
    expect(host.looks).toMatchObject([{ repositories: 1, held: 1 }]);
    host.locked.clear();
    expect(agents(await host.room.due())).toContain("agt_bora");
    expect(host.looks.at(-1)).toMatchObject({ repositories: 2, held: 0 });
  });

  it("does not cut off a turn that began after the app's list and before its repository's part", async () => {
    const host = new Host();
    const work = host.assign("/a", "haru");
    const [call] = await host.room.due();
    await host.room.cutOff(NONE);
    await host.deliver(call!);
    expect(await host.room.due()).toEqual([]);
    expect(host.calledAgain("/a", work)).toBe(false);
  });

  it("cuts off a turn already recorded, also when it is reported once more after the list", async () => {
    const host = new Host();
    const work = host.assign("/a", "haru");
    const [call] = await host.room.due();
    await host.deliver(call!);
    host.running.clear();
    await host.room.cutOff(NONE);
    await host.room.reported([
      { deliveryId: call!.deliveryId, outcome: "written", sessionId: "session-haru", code: null },
    ]);
    await host.room.due();
    expect(host.calledAgain("/a", work)).toBe(true);
  });

  it("reads each session once for a repository, however many of its turns were given out (pli_8dca1c5b)", async () => {
    const host = new Host();
    const given = ["haru", "bora"].map((name) => host.assign("/a", name));
    for (const call of await host.room.due()) await host.deliver(call);
    host.running.clear();
    await host.room.cutOff({ running: ["session-one", "session-two"], unknown: ["session-lost"] });
    host.digests.length = 0;
    await host.room.look().next();
    expect(host.digests.toSorted()).toEqual(["session-lost", "session-one", "session-two"]);
    expect(given.map((work) => host.calledAgain("/a", work))).toEqual([true, true]);
  });

  it("reads no session for a repository with no turn given out", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    await host.room.cutOff({ running: ["session-one"], unknown: ["session-lost"] });
    host.digests.length = 0;
    await host.room.look().next();
    expect(host.digests).toEqual([]);
  });

  it("gives out nothing more once the app comes back, until a look settles what is owed", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    const look = host.room.look();
    await look.next();
    await host.room.cutOff(NONE);
    for (;;) {
      const { calls, over } = await look.next();
      expect(calls).toEqual([]);
      if (over !== null) break;
    }
    expect(agents(await host.room.due())).toEqual(["agt_haru"]);
  });
});

describe("when records next move, as a look in parts reads it (pli_a39b02bf)", () => {
  const DEADLINE = "2026-12-22T09:10:00.000Z";
  const LATER = "2026-12-22T09:30:00.000Z";
  const rest = async (look: ReturnType<WorkRoom["look"]>) => {
    for (;;) {
      const { over } = await look.next();
      if (over !== null) return over.nextAt;
    }
  };

  it("answers a deadline that passed between a repository's two parts, and the next look ends it", async () => {
    const host = new Host();
    const work = host.waiting(DEADLINE);
    host.ms = Date.parse(DEADLINE) - 5;
    const look = host.room.look();
    await look.next();
    host.ms = Date.parse(DEADLINE) + 5;
    expect(await rest(look)).toBe(DEADLINE);
    expect(host.waits(work)).toBe(true);
    expect(await rest(host.room.look())).toBeNull();
    expect(host.waits(work)).toBe(false);
  });

  it("answers a deadline that passed while the first part wrote the end of another wait", async () => {
    const host = new Host();
    const ended = host.waiting("2026-12-22T09:05:00.000Z");
    const work = host.waiting(DEADLINE);
    host.ms = Date.parse(DEADLINE) - 5;
    host.moveMs = 10;
    expect(await rest(host.room.look())).toBe(DEADLINE);
    expect(host.waits(ended)).toBe(false);
    expect(host.waits(work)).toBe(true);
    expect(await rest(host.room.look())).toBeNull();
    expect(host.waits(work)).toBe(false);
  });

  it("answers it too for a repository whose cut-off turns are not settled", async () => {
    const host = new Host();
    host.waiting(DEADLINE);
    await host.room.cutOff(NONE);
    host.locked.add("/a");
    host.ms = Date.parse(DEADLINE) - 5;
    const look = host.room.look();
    await look.next();
    host.locked.clear();
    host.ms = Date.parse(DEADLINE) + 5;
    expect(await rest(look)).toBe(DEADLINE);
  });

  it("arms nothing for a deadline whose end could not be written, and still the one after it", async () => {
    const host = new Host();
    const work = host.waiting(DEADLINE);
    host.ms = Date.parse(DEADLINE) + 5;
    host.failing = 1;
    expect(await rest(host.room.look())).toBeNull();
    expect(host.waits(work)).toBe(true);
    host.waiting(LATER);
    host.failing = 1;
    expect(await rest(host.room.look())).toBe(LATER);
  });
});

describe("what a turn's end cost (pli_8dca1c5b)", () => {
  const ended = {
    end: { kind: "normal" as const },
    background: false,
    text: "Done.",
    said: [],
    shown: [],
  };

  it("says how long each end took to save, one that failed too", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    const [call] = await host.room.due();
    await host.deliver(call!);
    host.moveMs = 700;
    host.failing = 1;
    const end = () => host.room.ended(contextOf("haru"), "session-haru", ended);
    await expect(end()).rejects.toThrow("cannot be written");
    await end();
    expect(host.ends.map(({ part, saved }) => [part, saved])).toEqual([
      ["whole", false],
      ["whole", true],
    ]);
    for (const { steps, tookMs, restMs } of host.ends) {
      expect(steps.move).toBeGreaterThanOrEqual(700);
      expect(Object.values(steps).reduce((sum, ms) => sum + ms, restMs)).toBe(tookMs);
    }
  });

  it("logs its part, whether it was saved, and times only", () => {
    const steps = {
      told: 1,
      commits: 2,
      landed: 3,
      on_main: 4,
      pushed: 5,
      move: 6,
      next: 7,
      words: 8,
    };
    expect(workTurnEndLine({ part: "whole", saved: false, tookMs: 30, steps, restMs: 2 })).toBe(
      "work_turn_end part=whole saved=false took_ms=30 told_ms=1 commits_ms=2 landed_ms=3 on_main_ms=4 pushed_ms=5 move_ms=6 next_ms=7 words_ms=8 rest_ms=2",
    );
  });
});
