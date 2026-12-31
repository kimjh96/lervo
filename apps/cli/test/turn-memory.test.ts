import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedger,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { macMemoryPressure, type MemoryPressure } from "../src/mac-memory-pressure.js";
import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { MEMORY_STEP_MS, type TurnsHeldForMemory } from "../src/turn-memory-gate.js";
import {
  keepTurnsHeldForMemory,
  readTurnsHeldForMemory,
  turnsWaitForMemoryItems,
} from "../src/turns-held-for-memory.js";
import { residentRoomPorts } from "../src/work-link-resident.js";
import { callOf } from "../src/work-room-deliveries.js";
import type { LookCause } from "../src/work-room-resting.js";
import { WorkRoom, type WorkRoomPorts } from "../src/work-room.js";

/** pli_e350d104: under critical memory pressure Lervo starts no new agent turn, and says so. */
const START = "2026-12-26T00:00:00.000Z";
const after = (ms: number) => new Date(Date.parse(START) + ms).toISOString();
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const NAMES = ["haru", "bora", "nari"];
const context: RoomContext = {
  workspaceId: "wsp_room",
  projectId: "prj_one",
  repositoryRoot: "/a",
  provider: "claude",
  agentId: "agt_yuna",
  leadAgentId: "agt_yuna",
  team: [] as unknown as RoomContext["team"],
  sessions: new Map(NAMES.map((name) => [`agt_${name}`, `session-${name}`])),
};

/** Rooms of two repositories on a computer whose memory level the test sets. */
class Host {
  readonly ledgers = new Map<string, WorkLedger>([
    ["/a", EMPTY_WORK_LEDGER],
    ["/b", EMPTY_WORK_LEDGER],
  ]);
  level: MemoryPressure = "critical";
  reads = 0;
  ms = Date.parse(START);
  failing = false;
  readonly kept: (TurnsHeldForMemory | null)[] = [];
  readonly told: string[] = [];
  /** Repositories whose records do not read, and what an earlier core left. */
  readonly unread = new Set<string>();
  left: TurnsHeldForMemory | null = null;
  readonly unkept: unknown[] = [];
  readonly outcomes: string[] = [];
  readonly running = new Set<string>();
  /** How often the records of each repository changed. */
  private readonly heads = new Map<string, number>();
  private next = 1;
  readonly room: WorkRoom;

  constructor(gated = true) {
    const ports: WorkRoomPorts = {
      roots: async () => [...this.ledgers.keys()],
      recordsHead: (root) => this.heads.get(root) ?? 0,
      ledger: async (root) => {
        if (this.unread.has(root)) throw new Error("the records do not read");
        return this.ledgers.get(root)!;
      },
      landedFollows: async () => new Map(),
      unreadable: () => undefined,
      move: async (root, decide) => {
        const move = decide(this.ledgers.get(root)!);
        if (move.ok) this.fold(root, move.events);
        return move;
      },
      contextOf: async () => context,
      opening: async () => null,
      runs: (sessionId) => this.running.has(sessionId),
      judging: () => false,
      stopUnsaved: () => false,
      handsOut: () => true,
      changedFiles: async () => false,
      lastMessage: async () => null,
      mentioned: () => undefined,
      unrecorded: () => undefined,
      newItemId: () => this.id(),
      landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
      joinFailure: () => null,
      sessionDigest: async (sessionId) => `sha256:${sessionId}`,
      callTraced: ({ outcome }) => this.outcomes.push(outcome),
      now: () => new Date(this.ms).toISOString(),
    };
    if (gated)
      ports.memory = {
        level: async () => {
          this.reads += 1;
          return this.level;
        },
        waits: (sessionId, reason) => this.told.push(`${sessionId} ${reason}`),
        left: async () => this.left,
        keep: async (held) => {
          if (this.failing) throw new Error("the disk is full");
          this.kept.push(held);
        },
        unkept: (error) => this.unkept.push(error),
      };
    this.room = new WorkRoom(ports);
  }

  private id(): string {
    return `pli_${(this.next++).toString(16).padStart(24, "0")}`;
  }

  private fold(root: string, events: Parameters<typeof foldWorkLedger>[0]): void {
    this.ledgers.set(root, foldWorkLedger(events, this.ledgers.get(root)!));
    this.heads.set(root, (this.heads.get(root) ?? 0) + 1);
  }

  assign(root: string, to: string): string {
    const itemId = this.id();
    const move = assignWork(this.ledgers.get(root)!, {
      itemId,
      by: agent("yuna"),
      to: agent(to),
      parentId: null,
      title: `work of ${to}`,
      doneWhen: "it is finished",
      after: [],
      now: START,
    });
    if (!move.ok) throw new Error(move.code);
    this.fold(root, move.events);
    return itemId;
  }

  /** The room of a delivery is in the repository whose records hold its work. */
  private contextOf(deliveryId: string): RoomContext {
    const { itemId } = callOf(deliveryId)!;
    const [repositoryRoot] = [...this.ledgers].find(([, { records }]) => records.has(itemId))!;
    return { ...context, repositoryRoot };
  }

  /** One whole look: the agents called, and when the next look is due. */
  async look(cause: LookCause = "sessions"): Promise<{ called: string[]; nextAt: string | null }> {
    const look = this.room.look(cause);
    const calls: RoomDelivery[] = [];
    for (;;) {
      const part = await look.next();
      calls.push(...part.calls);
      if (part.over === null) continue;
      for (const { sessionId, deliveryId } of calls) {
        this.running.add(sessionId!);
        await this.room.began(this.contextOf(deliveryId), sessionId!, deliveryId);
      }
      return { called: calls.map(({ agentId }) => agentId), nextAt: part.over.nextAt };
    }
  }
}

describe("turns while the computer is short of memory", () => {
  it("starts none at a critical level, says which wait, and looks again by itself", async () => {
    const host = new Host();
    const haru = host.assign("/a", "haru");
    const bora = host.assign("/b", "bora");
    expect(await host.look()).toEqual({ called: [], nextAt: after(MEMORY_STEP_MS) });
    expect(host.outcomes).toEqual(["memory", "memory"]);
    expect(host.kept.at(-1)).toMatchObject({
      level: "critical",
      readAt: START,
      turns: [
        { root: "/a", itemId: haru, agentId: "agt_haru", reason: "critical", since: START },
        { root: "/b", itemId: bora, agentId: "agt_bora", reason: "critical", since: START },
      ],
    });
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toEqual([]);
    expect(host.kept.at(-1)).toMatchObject({
      readAt: after(MEMORY_STEP_MS),
      turns: [{ since: START }, { since: START }],
    });
    // The conversation is told once for each call, not at each look.
    expect(host.told).toEqual(["session-haru critical", "session-bora critical"]);
  });

  it("starts the turns that waited one after another, then as before", async () => {
    const host = new Host();
    for (const name of NAMES) host.assign("/a", name);
    await host.look();
    host.level = "warning";
    const starts: number[] = [];
    for (let step = 0; step < 3; step += 1) {
      host.ms += MEMORY_STEP_MS;
      const { called, nextAt } = await host.look();
      starts.push(called.length);
      expect(nextAt === null).toBe(step === 2);
      // A look for another reason in between starts nothing more.
      host.ms += 1;
      expect((await host.look()).called).toEqual([]);
    }
    expect(starts).toEqual([1, 1, 1]);
    expect(host.kept.at(-1)).toBeNull();
    host.running.clear();
    host.assign("/b", "haru");
    host.assign("/b", "bora");
    expect((await host.look()).called).toHaveLength(2);
  });

  it("starts every due turn at a normal or a warning level, with one read for a repository", async () => {
    for (const level of ["normal", "warning"] as const) {
      const host = new Host();
      host.level = level;
      for (const name of NAMES) host.assign("/a", name);
      expect((await host.look()).called).toHaveLength(3);
      expect(host.reads).toBe(1);
    }
  });

  it("reads a repository whose turn waits at each step, though its records did not change", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    host.assign("/b", "bora");
    await host.look();
    // The timer asks for these looks for the records alone, sooner than a resting repository is read.
    host.ms += MEMORY_STEP_MS;
    expect(await host.look("records")).toEqual({ called: [], nextAt: after(2 * MEMORY_STEP_MS) });
    expect(host.kept.at(-1)!.turns).toMatchObject([
      { root: "/a", since: START },
      { root: "/b", since: START },
    ]);
    host.level = "normal";
    for (const next of ["agt_haru", "agt_bora"]) {
      host.ms += MEMORY_STEP_MS;
      expect((await host.look("records")).called).toEqual([next]);
    }
    expect(host.kept.at(-1)).toBeNull();
    const { reads } = host;
    host.ms += MEMORY_STEP_MS;
    expect((await host.look("records")).called).toEqual([]);
    expect(host.reads).toBe(reads);
  });

  it("reads no level while no turn is due, and clears once what an earlier core left", async () => {
    const host = new Host();
    await host.look();
    await host.look();
    expect(host.reads).toBe(0);
    expect(host.kept).toEqual([null]);
  });

  it("starts turns one at a time while the level is unknown, and none just after a critical one", async () => {
    const host = new Host();
    host.level = "unknown";
    host.assign("/a", "haru");
    host.assign("/a", "bora");
    expect((await host.look()).called).toHaveLength(1);
    // Nothing was critical yet, so nothing says it was.
    expect(host.told).toEqual(["session-bora level_unread"]);
    host.ms += MEMORY_STEP_MS;
    host.level = "critical";
    expect((await host.look()).called).toEqual([]);
    host.level = "unknown";
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toEqual([]);
    host.ms += 60_000;
    expect((await host.look()).called).toEqual(["agt_bora"]);
  });

  it("lets a repository it cannot read keep no other waiting, and does not say its turns wait", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    await host.look();
    host.unread.add("/a");
    host.level = "normal";
    for (const name of NAMES) host.assign("/b", name);
    host.ms += MEMORY_STEP_MS;
    // One step may pass for a turn that is not found again; then all start, none after another.
    expect(await host.look()).toEqual({ called: [], nextAt: after(2 * MEMORY_STEP_MS) });
    expect(host.kept.at(-1)!.turns.map(({ root, reason }) => `${root} ${reason}`)).toEqual([
      "/b behind_others",
      "/b behind_others",
      "/b behind_others",
    ]);
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toHaveLength(3);
    expect(host.kept.at(-1)).toBeNull();
    // For a while its turn is looked for at each memory step. Then only its records are asked for
    // again, as after every look that could not read some (ADR-0980).
    const next = async () => Date.parse((await host.look()).nextAt!) - host.ms;
    host.ms += 5 * 60_000;
    expect(await next()).toBe(MEMORY_STEP_MS);
    host.ms += 5 * 60_000;
    expect(await next()).toBe(30_000);
    host.running.clear();
    host.unread.clear();
    expect((await host.look()).called).toEqual(["agt_haru"]);
  });

  it("starts the turn that waits longest before calls that came later", async () => {
    const host = new Host();
    host.assign("/b", "bora");
    await host.look();
    host.level = "normal";
    host.assign("/a", "haru");
    host.assign("/a", "nari");
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toEqual(["agt_bora"]);
    expect(host.kept.at(-1)!.turns.map(({ reason }) => reason)).toEqual([
      "behind_others",
      "behind_others",
    ]);
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toEqual(["agt_haru", "agt_nari"]);
  });

  it("starts turns that all waited for the level by when their wait began", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    host.assign("/b", "bora");
    await host.look();
    host.assign("/a", "nari");
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toEqual([]);
    host.level = "normal";
    for (const next of ["agt_haru", "agt_bora", "agt_nari"]) {
      host.ms += MEMORY_STEP_MS;
      expect((await host.look()).called).toEqual([next]);
    }
  });

  it("holds nothing for a repository that is gone", async () => {
    const host = new Host();
    host.assign("/a", "haru");
    await host.look();
    host.ledgers.delete("/a");
    host.level = "normal";
    host.assign("/b", "bora");
    host.assign("/b", "nari");
    expect(await host.look()).toEqual({ called: ["agt_bora", "agt_nari"], nextAt: null });
    expect(host.kept.at(-1)).toBeNull();
  });

  it("goes on one after another where an earlier core ended, not from what is old", async () => {
    const host = new Host();
    for (const name of NAMES) host.assign("/a", name);
    await host.look();
    const next = (ms: number) => {
      const core = new Host();
      core.ledgers.set("/a", host.ledgers.get("/a")!);
      core.left = host.kept.at(-1)!;
      core.level = "normal";
      core.ms += ms;
      return core;
    };
    const soon = next(MEMORY_STEP_MS);
    expect((await soon.look()).called).toEqual(["agt_haru"]);
    expect(soon.told).toEqual([]);
    expect((await next(60 * 60_000).look()).called).toHaveLength(3);
  });

  it("goes on when the clock is set back", async () => {
    const host = new Host();
    for (const name of NAMES) host.assign("/a", name);
    await host.look();
    host.level = "normal";
    host.ms += MEMORY_STEP_MS;
    expect((await host.look()).called).toHaveLength(1);
    host.ms -= 60 * 60_000;
    expect((await host.look()).called).toHaveLength(1);
  });

  it("goes on holding and says so when what waits cannot be kept", async () => {
    const host = new Host();
    host.failing = true;
    host.assign("/a", "haru");
    expect(await host.look()).toEqual({ called: [], nextAt: after(MEMORY_STEP_MS) });
    expect(host.unkept).toHaveLength(1);
  });

  it("holds nothing where no level is read", async () => {
    const host = new Host(false);
    host.assign("/a", "haru");
    expect(await host.look()).toEqual({ called: ["agt_haru"], nextAt: null });
  });
});

describe("the level the kernel says", () => {
  it("is the kernel's number, and unknown with one word of it until a read succeeds", async () => {
    const unread: unknown[] = [];
    const answers: (string | Error)[] = ["1\n", "2\n", "4\n", "3\n", new Error("gone"), "1\n", ""];
    const level = macMemoryPressure(
      (error) => unread.push(error),
      async () => {
        const answer = answers.shift()!;
        if (typeof answer !== "string") throw answer;
        return answer;
      },
    );
    const read: MemoryPressure[] = [];
    while (answers.length > 0) read.push(await level());
    expect(read).toEqual([
      "normal",
      "warning",
      "critical",
      "unknown",
      "unknown",
      "normal",
      "unknown",
    ]);
    expect(unread).toHaveLength(2);
    expect(unread[0]).toMatchObject({ code: "memory_pressure_level_unknown" });
  });

  it("is unknown when the program that reads it does not answer in time", async () => {
    const unread: unknown[] = [];
    const began = Date.now();
    const level = macMemoryPressure((error) => unread.push(error), undefined, {
      file: "/bin/sleep",
      arguments: ["30"],
      deadlineMs: 50,
    });
    expect(await level()).toBe("unknown");
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(unread).toMatchObject([{ code: "read_timed_out" }]);
  });

  it.runIf(process.platform === "darwin")("is read by the resident core's own ports", async () => {
    const told: unknown[] = [];
    const lines: string[] = [];
    const { memory } = residentRoomPorts(
      () => undefined,
      (line) => lines.push(line),
      (...notice) => told.push(notice),
    );
    expect(["normal", "warning", "critical"]).toContain(await memory!.level());
    memory!.waits("session-haru", "critical");
    memory!.unkept(Object.assign(new Error("full"), { code: "ENOSPC" }));
    expect(told).toEqual([["session-haru", "work_waits_for_memory", { reason: "critical" }]]);
    expect(lines).toEqual(["turns_held_for_memory_unkept error=Error:ENOSPC"]);
  });

  it.runIf(process.platform === "darwin")("is read from this Mac", async () => {
    const unread: unknown[] = [];
    expect(["normal", "warning", "critical"]).toContain(
      await macMemoryPressure((error) => unread.push(error))(),
    );
    expect(unread).toEqual([]);
  });
});

describe("the owner's list of turns that wait", () => {
  const directories: string[] = [];
  afterEach(async () => {
    for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
  });
  const turn = {
    root: "/a",
    itemId: "pli_one",
    revision: 2,
    agentId: "agt_haru",
    workspaceId: "wsp_room",
    reason: "critical" as const,
    since: START,
  };
  const held: TurnsHeldForMemory = {
    level: "critical",
    readAt: after(MEMORY_STEP_MS),
    turns: [turn, { ...turn, root: "/b" }],
  };

  it("keeps what waits in a private file, and tells nothing from unreadable", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-turn-memory-"));
    directories.push(directory);
    const path = resolve(directory, "turns-held-for-memory.json");
    expect(await readTurnsHeldForMemory(path)).toBeNull();
    await keepTurnsHeldForMemory(path, held);
    expect(await readTurnsHeldForMemory(path)).toEqual(held);
    expect((await stat(path)).mode & 0o077).toBe(0);
    await keepTurnsHeldForMemory(path, null);
    expect(await readTurnsHeldForMemory(path)).toBeNull();
    for (const broken of ["{", "{}", '{"held":{}}', '{"held":{"turns":[{}]}}']) {
      await writeFile(path, broken);
      expect(await readTurnsHeldForMemory(path)).toBe("unreadable");
    }
  });

  it("names the turns of its own repository with the reason and the time of the read", () => {
    const records = new Map([["pli_one", { title: "Fix the lock" }]]) as unknown as Pick<
      WorkLedger["records"],
      "get"
    >;
    const [item, ...rest] = turnsWaitForMemoryItems(held, "/a", records);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      kind: "turns_wait_for_memory",
      requiresUserAction: false,
      reason: "critical",
      level: "critical",
      since: START,
      turns: [{ workItemId: "pli_one", revision: 2, title: "Fix the lock", agentId: "agt_haru" }],
    });
    expect(item!.instruction).toContain("1 agent turn waits because this computer was critically");
    const said = (reason: "level_unread" | "behind_others") =>
      turnsWaitForMemoryItems({ ...held, turns: [{ ...turn, reason }] }, "/a", records)[0]!
        .instruction;
    expect(said("level_unread")).toContain("because Lervo could not read how short of memory");
    expect(said("behind_others")).toContain("waits behind turns that waited for this computer");
    expect(turnsWaitForMemoryItems(held, "/c", records)).toEqual([]);
    expect(turnsWaitForMemoryItems(null, "/a", records)).toEqual([]);
    expect(turnsWaitForMemoryItems("unreadable", "/a", records)).toMatchObject([
      { level: "unknown", turns: null },
    ]);
  });
});
