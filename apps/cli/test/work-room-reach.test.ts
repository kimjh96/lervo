import {
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { callOf } from "../src/work-room-deliveries.js";
import { WorkRoom, type WorkRoomPorts } from "../src/work-room.js";

/**
 * pli_98646d07 (1): a call reaches the session where its agent works now, also while that session's
 * ended turn waits for what it started. On 2026-12-03 Haru's land record became ready at 18:41:05Z,
 * and its call waited until 19:23Z while Haru's sub-conversation watched for tags that the lifted
 * freeze no longer needed.
 */
const at = "2026-12-03T18:30:00.000Z";
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const names = ["yuna", "haru"] as const;
type Name = (typeof names)[number];
const agent = (name: Name): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const session = (name: Name) => `session-${name}`;
const context = (name: Name): RoomContext => ({
  workspaceId: "wsp_room",
  projectId: "prj_one",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId: `agt_${name}`,
  leadAgentId: "agt_yuna",
  team: names.map((each) => ({
    agentId: `agt_${each}`,
    displayName: each,
    role: "Engineer",
  })) as unknown as RoomContext["team"],
  sessions: new Map(names.map((each) => [`agt_${each}`, session(each)])),
});
const items = (turns: readonly RoomDelivery[]) =>
  turns.map(({ deliveryId }) => callOf(deliveryId)?.itemId);

class Host {
  ledger: WorkLedger = EMPTY_WORK_LEDGER;
  readonly running = new Set<string>();
  readonly background = new Set<string>();
  private next = 1;
  readonly room = new WorkRoom({
    roots: async () => ["/repo"],
    ledger: async () => this.ledger,
    landedFollows: async () => new Map(),
    unreadable: () => undefined,
    move: async (_root, decide, digest = null) => {
      const move = decide(this.ledger);
      if (!move.ok) return move;
      const events = move.events.map((event) =>
        event.type === "plan.work.called"
          ? { ...event, payload: { ...event.payload, providerSessionDigest: digest } }
          : event,
      );
      this.ledger = foldWorkLedger(events, this.ledger);
      return move;
    },
    contextOf: async (workspaceId) => ({ ...context("yuna"), workspaceId }),
    opening: async () => null,
    runs: (sessionId) => this.running.has(sessionId),
    judging: () => false,
    stopUnsaved: () => false,
    handsOut: () => true,
    changedFiles: async () => false,
    lastMessage: async (sessionId) => `(read back) ${sessionId}`,
    mentioned: () => undefined,
    unrecorded: () => undefined,
    newItemId: () => id(this.next++),
    landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
    joinFailure: () => null,
    sessionDigest: async (sessionId) =>
      `sha256:${Buffer.from(sessionId).toString("hex").padEnd(64, "0").slice(0, 64)}`,
    now: () => at,
  } satisfies WorkRoomPorts);

  apply(move: WorkMove): string {
    if (!move.ok) throw new Error(move.code);
    this.ledger = foldWorkLedger(move.events, this.ledger);
    return move.itemId;
  }
  async owner(to: Name): Promise<string> {
    await this.room.ownerWrote(context(to), session(to), this.running.has(session(to)));
    this.running.add(session(to));
    return [...this.ledger.records.keys()].at(-1)!;
  }
  assign(by: Name, to: Name, parentId: string, title: string): string {
    const itemId = id(this.next++);
    return this.apply(
      assignWork(this.ledger, {
        itemId,
        by: agent(by),
        to: agent(to),
        parentId,
        title,
        doneWhen: "it is finished",
        after: [],
        now: at,
      }),
    );
  }
  done(by: Name, itemId: string): void {
    this.apply(
      finishWork(this.ledger, {
        itemId,
        by: agent(by),
        turnItemId: itemId,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: at,
      }),
    );
  }
  async end(name: Name, text: string): Promise<RoomDelivery[]> {
    this.running.delete(session(name));
    await this.room.ended(context(name), session(name), {
      end: { kind: "normal" },
      text,
      said: text.includes("@") ? [text] : [],
      shown: [],
      background: this.background.has(session(name)),
      startedMs: null,
    });
    return this.room.due();
  }
  async deliver(turns: readonly RoomDelivery[]): Promise<void> {
    for (const turn of turns) {
      const name = turn.agentId.slice(4) as Name;
      await this.room.began(context(name), session(name), turn.deliveryId);
      this.running.add(session(name));
    }
  }
}

describe("a call reaches a session whose end waits for its watch (pli_98646d07)", () => {
  it("goes out at once, and the watch's end still wakes the record it waited on (Haru, 18:41Z)", async () => {
    const host = new Host();
    const root = await host.owner("yuna");
    const watched = host.assign("yuna", "haru", root, "Watch the release");
    await host.deliver(await host.end("yuna", "Haru, watch the release."));
    host.background.add(session("haru"));
    expect(await host.end("haru", "Watching for the release tags.")).toEqual([]);
    expect(host.ledger.waits.get(watched)).toMatchObject({ ended: null });
    // The freeze ends, and the land work is ready: it reaches the waiting session now.
    const land = host.assign("yuna", "haru", root, "Land PR #1038 once the freeze lifts");
    const turns = await host.room.due();
    expect(items(turns)).toEqual([land]);
    await host.deliver(turns);
    host.done("haru", land);
    expect(items(await host.end("haru", "Landed."))).not.toContain(land);
    // The record the watch was for still waits with Haru, and nothing went up.
    expect(host.ledger.records.get(watched)).toMatchObject({ with: agent("haru"), again: false });
    host.background.clear();
    await host.room.backgroundEnded(context("haru"), session("haru"));
    const woken = await host.room.due();
    expect(items(woken)).toContain(watched);
    expect(host.ledger.records.get(watched)).toMatchObject({ with: agent("haru"), again: false });
  });

  it("judges an end the records do not hold as a wait before a call goes out (pli_76a1a262)", async () => {
    const host = new Host();
    const root = await host.owner("yuna");
    const given = host.assign("yuna", "haru", root, "Give a result");
    await host.deliver(await host.end("yuna", "Haru, go."));
    // Haru's turn gives its result and ends while its command runs: no record waits for it.
    host.done("haru", given);
    host.background.add(session("haru"));
    await host.end("haru", "Done; a command still runs.");
    expect(host.ledger.waits.size).toBe(0);
    // The held end holds no call yet: none is due for Haru.
    expect(items(await host.room.due())).toEqual([root]);
    const more = host.assign("yuna", "haru", root, "More work");
    // Rule 2 judges the held end first, so its result went to Yuna, and the new work goes out.
    expect(items(await host.room.due())).toContain(more);
    expect(host.ledger.records.get(given)).toMatchObject({ with: agent("yuna") });
    // The command's end later judges nothing again.
    host.background.clear();
    await host.room.backgroundEnded(context("haru"), session("haru"));
    expect(items(await host.room.due())).toContain(more);
  });
});
