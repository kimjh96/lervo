import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import type { RoomContext } from "../src/room-delivery.js";
import { residentRoomPorts } from "../src/work-link-resident.js";
import { type WorkLook, workLookLine } from "../src/work-look-cost.js";
import { WorkRoom, type WorkRoomPorts } from "../src/work-room.js";

/**
 * pli_0f27aa00: a look reads every repository's records on every record change, and nothing said
 * how long that took or how much it read. Each look now says both, and a failed look too.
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
  contextsFailing = 0;
  /** Whether Haru's turn runs, so each of Haru's calls is held back and stays due. */
  haruRuns = false;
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
    unreadable: () => undefined,
    move: async (root, decide) => {
      const move = decide(this.ledgers.get(root)!);
      if (move.ok) this.ledgers.set(root, foldWorkLedger(move.events, this.ledgers.get(root)!));
      return move;
    },
    contextOf: async () => {
      this.contexts += 1;
      if (this.contextsFailing > 0) {
        this.contextsFailing -= 1;
        throw new Error("launch records unreadable");
      }
      return context;
    },
    opening: async () => null,
    runs: (sessionId) => this.haruRuns && sessionId === "session-haru",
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
    sessionDigest: async () => null,
    lookFailed: (error) => this.lookFailures.push(error),
    looked: (look) => this.looks.push(look),
    now: () => new Date(this.ms).toISOString(),
  } satisfies WorkRoomPorts);

  /** Work for Haru in the repository `root`, whose call the next look gives out. */
  given(root: string): void {
    const itemId = id(this.next++);
    const move = assignWork(this.ledgers.get(root)!, {
      itemId,
      by: agent("yuna"),
      to: agent("haru"),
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
    // Nothing was owed, so settling read nothing; the look read both repositories.
    expect(host.looks).toEqual([
      { tookMs: 2 * READ_MS, settleMs: 0, repositories: 2, held: 0, given: 1 },
    ]);
  });

  it("counts a repository held for its cut-off turns as held, not read, and the time settling took", async () => {
    const host = new Host();
    host.given("/a");
    host.locked.add("/b");
    // The app came back: settling reads both; "/b" cannot be read, so the look skips it.
    expect(await host.room.cutOff(NONE)).toHaveLength(1);
    expect(host.looks).toEqual([
      { tookMs: 3 * READ_MS, settleMs: 2 * READ_MS, repositories: 1, held: 1, given: 1 },
    ]);
  });

  it("says a look whose cut-off turns could not be settled, with its time and nothing read", async () => {
    const host = new Host();
    host.given("/a");
    host.rootsFail = true;
    expect(await host.room.cutOff(NONE)).toEqual([]);
    expect(host.lookFailures).toEqual([new Error("registry unreadable")]);
    expect(host.looks).toEqual([{ tookMs: 0, settleMs: null, repositories: 0, held: 0, given: 0 }]);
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
    ports.looked!({ tookMs: 1234, settleMs: 56, repositories: 7, held: 1, given: 2 });
    ports.looked!({ tookMs: 9, settleMs: null, repositories: 0, held: 0, given: 0 });
    expect(lines).toEqual([
      "work_look took_ms=1234 settle_ms=56 repositories=7 held=1 given=2",
      "work_look took_ms=9 settle_ms=failed repositories=0 held=0 given=0",
    ]);
    expect(workLookLine({ tookMs: 0, settleMs: 0, repositories: 0, held: 0, given: 0 })).toBe(
      "work_look took_ms=0 settle_ms=0 repositories=0 held=0 given=0",
    );
  });
});
