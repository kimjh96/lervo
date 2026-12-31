import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedger,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import type { RoomContext } from "../src/room-delivery.js";
import { residentRoomPorts } from "../src/work-link-resident.js";
import {
  CALL_PARTS,
  type CallPart,
  type CallsCost,
  LOOK_STEPS,
  type LookStep,
  type WorkLook,
  workLookLine,
} from "../src/work-look-cost.js";
import { WorkRoom, type WorkRoomPorts } from "../src/work-room.js";

/**
 * pli_0f27aa00: a look read every repository's records on every record change, and nothing said how
 * long that took or how much it read. Each look now says both, and a failed look too.
 */
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const context: RoomContext = {
  workspaceId: "wsp_room",
  projectId: "prj_one",
  repositoryRoot: "/a",
  provider: "claude",
  agentId: "agt_yuna",
  leadAgentId: "agt_yuna",
  team: [] as unknown as RoomContext["team"],
  sessions: new Map([["agt_haru", "session-haru"]]),
};
/** What one read of a repository's records costs on this host's clock. */
const READ_MS = 1000;
const NONE = { running: [], unknown: [] };
/** Each step's time: the steps named take theirs, every other step none. */
const steps = (took: Partial<Record<LookStep, number>> = {}): Record<LookStep, number> =>
  Object.fromEntries(LOOK_STEPS.map((step) => [step, took[step] ?? 0])) as Record<LookStep, number>;
/** What deciding `pending` calls took: the parts named take theirs, every other part none. */
const calls = (pending = 0, took: Partial<Record<CallPart, number>> = {}): CallsCost => ({
  pending,
  parts: Object.fromEntries(CALL_PARTS.map((part) => [part, took[part] ?? 0])) as Record<
    CallPart,
    number
  >,
});

class Host {
  readonly ledgers = new Map<string, WorkLedger>([
    ["/a", EMPTY_WORK_LEDGER],
    ["/b", EMPTY_WORK_LEDGER],
  ]);
  readonly looks: WorkLook[] = [];
  readonly lookFailures: unknown[] = [];
  /** The repositories whose records cannot be read. */
  readonly locked = new Set<string>();
  rootsFail = false;
  /** How many times a conversation was loaded, and how many loads fail before one reads. */
  contexts = 0;
  /** How many of those loads were given the look's own reader of teams. */
  teamsShared = 0;
  contextsFailing = 0;
  /** What loading a conversation costs on this host's clock. */
  contextMs = 0;
  /** Whether Haru's turn runs, so each of Haru's calls is held back and stays due. */
  haruRuns = false;
  /** What each read of a session or an agent asked for, in order, and what one costs. */
  readonly reads: string[] = [];
  readMs = 0;
  /** Whether Haru's session was offered each call before, and what one call's words cost to read. */
  offered = true;
  wordsMs = 0;
  /** How many reads of a session's digest fail before one succeeds. */
  digestsFailing = 0;
  private read(what: string): void {
    this.reads.push(what);
    this.ms += this.readMs;
  }
  private ms = Date.parse("2026-12-18T09:00:00.000Z");
  private next = 1;
  readonly room = new WorkRoom({
    roots: async () => {
      if (this.rootsFail) throw new Error("registry unreadable");
      return [...this.ledgers.keys()];
    },
    // Each read takes its time on the clock, so a look's time counts the reads it made.
    ledger: async (root) => {
      this.ms += READ_MS;
      if (this.locked.has(root)) throw new Error("unreadable");
      return this.ledgers.get(root)!;
    },
    landedFollows: async () => new Map(),
    unreadable: () => undefined,
    move: async (root, decide) => {
      const move = decide(this.ledgers.get(root)!);
      if (move.ok) this.ledgers.set(root, foldWorkLedger(move.events, this.ledgers.get(root)!));
      return move;
    },
    contextOf: async (_workspaceId, teamOf) => {
      this.contexts += 1;
      this.teamsShared += teamOf === undefined ? 0 : 1;
      this.ms += this.contextMs;
      if (this.contextsFailing > 0) {
        this.contextsFailing -= 1;
        throw new Error("launch records unreadable");
      }
      return context;
    },
    opening: async (_workspaceId, agentId) => {
      this.read(`opening ${agentId}`);
      return null;
    },
    offers: {
      of: async (digest) => {
        this.read(`offers ${digest}`);
        return { has: () => this.offered };
      },
      offer: async () => {
        this.read("offer");
        return "offered";
      },
      told: async () => [],
      clear: async () => undefined,
      failed: () => undefined,
    },
    runs: (sessionId) => this.haruRuns && sessionId === "session-haru",
    judging: () => false,
    stopUnsaved: () => false,
    handsOut: () => true,
    changedFiles: async () => false,
    lastMessage: async () => null,
    reasons: async () => {
      this.ms += this.wordsMs;
      return [];
    },
    mentioned: () => undefined,
    unrecorded: () => undefined,
    newItemId: () => id(this.next++),
    landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
    joinFailure: () => null,
    sessionDigest: async (sessionId) => {
      this.read(`digest ${sessionId}`);
      if (this.digestsFailing > 0) {
        this.digestsFailing -= 1;
        throw new Error("launch records unreadable");
      }
      return `digest-of-${sessionId}`;
    },
    lookFailed: (error) => this.lookFailures.push(error),
    looked: (look) => this.looks.push(look),
    now: () => new Date(this.ms).toISOString(),
  } satisfies WorkRoomPorts);

  /** Work for an agent in the repository `root`, whose call the next look gives out. */
  given(root: string, to = "haru"): void {
    const itemId = id(this.next++);
    const move = assignWork(this.ledgers.get(root)!, {
      itemId,
      by: agent("yuna"),
      to: agent(to),
      parentId: null,
      // Work with the same words is one record.
      title: `work ${itemId}`,
      doneWhen: "it is finished",
      after: [],
      now: "2026-12-18T09:00:00.000Z",
    });
    if (!move.ok) throw new Error(move.code);
    this.ledgers.set(root, foldWorkLedger(move.events, this.ledgers.get(root)!));
  }
}

describe("what each look of the work room cost (pli_0f27aa00)", () => {
  it("says its time, the repositories it read, and the calls it gave out", async () => {
    const host = new Host();
    host.given("/a");
    expect(await host.room.due()).toHaveLength(1);
    // Nothing was owed, so settling read nothing; each of a repository's two parts read it.
    expect(host.looks).toEqual([
      {
        tookMs: 4 * READ_MS,
        settleMs: 0,
        longestMs: READ_MS,
        repositories: 2,
        resting: 0,
        held: 0,
        given: 1,
        steps: steps({ read: 4 * READ_MS }),
        slowestMs: 2 * READ_MS,
        calls: calls(1),
      },
    ]);
  });

  it("names the step that took the time, summed over repositories, and the slowest repository (pli_48ffcee4)", async () => {
    const host = new Host();
    host.contextMs = 300;
    host.given("/a");
    host.given("/b");
    host.locked.add("/b");
    expect(await host.room.due()).toHaveLength(1);
    // "/b" did not read, so only "/a" looked for its call: its two reads and its call are its time.
    // The failed read of "/b" counts as a read, not toward "/a", and is not tried in its second part.
    expect(host.looks).toEqual([
      {
        tookMs: 3 * READ_MS + 300,
        settleMs: 0,
        longestMs: READ_MS + 300,
        repositories: 1,
        resting: 0,
        held: 0,
        given: 1,
        steps: steps({ read: 3 * READ_MS, calls: 300 }),
        slowestMs: 2 * READ_MS + 300,
        calls: calls(1, { conversations: 300 }),
      },
    ]);
  });

  it("counts a repository held for its cut-off turns as held, not read, and the time settling took", async () => {
    const host = new Host();
    host.given("/a");
    host.locked.add("/b");
    // The app came back: settling reads both; "/b" cannot be read, so the look only tries its time.
    await host.room.cutOff(NONE);
    expect(await host.room.due()).toHaveLength(1);
    expect(host.looks).toEqual([
      {
        tookMs: 5 * READ_MS,
        settleMs: 2 * READ_MS,
        longestMs: 2 * READ_MS,
        repositories: 1,
        resting: 0,
        held: 1,
        given: 1,
        steps: steps({ read: 2 * READ_MS }),
        slowestMs: 2 * READ_MS,
        calls: calls(1),
      },
    ]);
  });

  it("says a look whose cut-off turns could not be settled, with its time and nothing read", async () => {
    const host = new Host();
    host.given("/a");
    host.rootsFail = true;
    await host.room.cutOff(NONE);
    expect(await host.room.due()).toEqual([]);
    expect(host.lookFailures).toEqual([new Error("registry unreadable")]);
    expect(host.looks).toEqual([
      {
        tookMs: 0,
        settleMs: null,
        longestMs: 0,
        repositories: 0,
        resting: 0,
        held: 0,
        given: 0,
        steps: steps(),
        slowestMs: 0,
        calls: calls(),
      },
    ]);
  });

  it("loads a conversation once however many of its calls it looks at, and again at the next look (pli_d9f2fa68)", async () => {
    const host = new Host();
    host.haruRuns = true;
    for (let n = 0; n < 3; n += 1) host.given("/a");
    // Haru's turn runs, so each call is held back and the look reaches all three.
    expect(await host.room.due()).toEqual([]);
    expect(host.contexts).toBe(1);
    expect(await host.room.due()).toEqual([]);
    expect(host.contexts).toBe(2);
    // Each load reads the team through the look, which reads each once (pli_51f7663a).
    expect(host.teamsShared).toBe(host.contexts);
  });

  it("reads an agent's session and its offers once however many of its calls wait, and again at the next look (pli_f3c31bcc)", async () => {
    const host = new Host();
    host.haruRuns = true;
    host.readMs = 10;
    for (let n = 0; n < 3; n += 1) host.given("/a");
    const once = ["opening agt_haru", "digest session-haru", "offers digest-of-session-haru"];
    expect(await host.room.due()).toEqual([]);
    expect(host.reads).toEqual(once);
    expect(await host.room.due()).toEqual([]);
    expect(host.reads).toEqual([...once, ...once]);
    expect(host.looks.map(({ calls: decided }) => decided)).toEqual([
      calls(3, { sessions: 20, offers: 10 }),
      calls(3, { sessions: 20, offers: 10 }),
    ]);
  });

  it("counts the words of a call and the write of its offer, for a running turn and a free agent", async () => {
    const host = new Host();
    Object.assign(host, { haruRuns: true, offered: false, readMs: 10, wordsMs: 100 });
    host.given("/a");
    host.given("/a", "bora");
    expect(await host.room.due()).toHaveLength(1);
    expect(host.reads).toEqual([
      ...["opening agt_haru", "digest session-haru", "offers digest-of-session-haru", "offer"],
      "opening agt_bora",
    ]);
    expect(host.looks[0]!.calls).toEqual(calls(2, { sessions: 30, offers: 20, texts: 200 }));
  });

  it("reads a session again in the same look after a read that failed", async () => {
    const host = new Host();
    host.haruRuns = true;
    host.digestsFailing = 1;
    host.given("/a");
    host.given("/a");
    expect(await host.room.due()).toEqual([]);
    expect(host.reads.filter((what) => what.startsWith("digest"))).toHaveLength(2);
  });

  it("loads a conversation again in the same look after a load that failed", async () => {
    const host = new Host();
    host.given("/a");
    host.given("/a");
    host.contextsFailing = 1;
    // The first call's load fails and that call waits; the second loads it again and goes out.
    expect(await host.room.due()).toHaveLength(1);
    expect(host.contexts).toBe(2);
  });

  it("is logged by the resident core as counts and times only", () => {
    const lines: string[] = [];
    const ports = residentRoomPorts(
      () => undefined,
      (line) => lines.push(line),
      () => undefined,
    );
    const read = { steps: steps({ read: 800, close_landed: 300, calls: 70 }), slowestMs: 900 };
    const decided = calls(9, { conversations: 40, sessions: 5, offers: 6, texts: 7 });
    ports.looked!({
      tookMs: 1234,
      settleMs: 56,
      longestMs: 400,
      repositories: 7,
      resting: 3,
      held: 1,
      given: 2,
      ...read,
      calls: decided,
    });
    ports.looked!({
      tookMs: 9,
      settleMs: null,
      longestMs: 9,
      repositories: 0,
      resting: 0,
      held: 0,
      given: 0,
      steps: steps(),
      slowestMs: 0,
      calls: calls(),
    });
    const none = "read_ms=0 landed_waits_ms=0 waits_run_out_ms=0 handed_runs_ms=0 runners_ms=0";
    const undecided =
      "pending=0 call_conversations_ms=0 call_sessions_ms=0 call_offers_ms=0 call_texts_ms=0";
    expect(lines).toEqual([
      "work_look took_ms=1234 settle_ms=56 longest_ms=400 repositories=7 resting=3 held=1 given=2 slowest_ms=900 " +
        "read_ms=800 landed_waits_ms=0 waits_run_out_ms=0 handed_runs_ms=0 runners_ms=0 " +
        "close_landed_ms=300 delegate_ms=0 calls_ms=70 pending=9 " +
        "call_conversations_ms=40 call_sessions_ms=5 call_offers_ms=6 call_texts_ms=7",
      "work_look took_ms=9 settle_ms=failed longest_ms=9 repositories=0 resting=0 held=0 given=0 slowest_ms=0 " +
        `${none} close_landed_ms=0 delegate_ms=0 calls_ms=0 ${undecided}`,
    ]);
    expect(
      workLookLine({
        tookMs: 0,
        settleMs: 0,
        longestMs: 0,
        repositories: 0,
        resting: 0,
        held: 0,
        given: 0,
        steps: steps(),
        slowestMs: 0,
        calls: calls(),
      }),
    ).toBe(
      "work_look took_ms=0 settle_ms=0 longest_ms=0 repositories=0 resting=0 held=0 given=0 slowest_ms=0 " +
        `${none} close_landed_ms=0 delegate_ms=0 calls_ms=0 ${undecided}`,
    );
  });
});
