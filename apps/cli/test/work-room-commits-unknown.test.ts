import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedger,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { describe, expect, it, onTestFinished } from "vitest";

import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { ownerLine } from "../src/work-call-text.js";
import type { TurnCommits, TurnCommitsUnread } from "../src/work-room-port-contract.js";
import { WorkRoom, type WorkRoomPorts } from "../src/work-room.js";
import { turnCommits } from "../src/work-turn-commits.js";

/**
 * pli_16a8adf0: a turn end whose commits nobody could read says so. Before, the port answered
 * "nothing committed" when it found no worktree or its lookup failed, so the requester read that its
 * worker stopped without a result. The work still goes up after a second such end: a session with
 * no worktree Lervo can name never has one, and work kept with it would rest where nothing calls it
 * (Orin, pli_b3d62b3b).
 */
const at = "2026-12-18T18:00:00.000Z";
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const names = ["yuna", "haru"] as const;
type Name = (typeof names)[number];
const agent = (name: Name): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const session = (name: Name) => `session-${name}`;
const digest = (sessionId: string) =>
  `sha256:${Buffer.from(sessionId).toString("hex").padEnd(64, "0").slice(0, 64)}`;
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

class Host {
  ledger: WorkLedger = EMPTY_WORK_LEDGER;
  commits: TurnCommits = false;
  /** The worktree whose real commits are read, instead of `commits`. */
  worktree: string | null = null;
  readonly unread: TurnCommitsUnread[] = [];
  private next = 1;
  private calls: RoomDelivery[] = [];
  private readonly ports = {
    roots: async () => ["/repo"],
    ledger: async () => this.ledger,
    landedFollows: async () => new Map(),
    unreadable: () => undefined,
    move: async (_root, decide) => {
      const move = decide(this.ledger);
      if (move.ok) this.ledger = foldWorkLedger(move.events, this.ledger);
      return move;
    },
    contextOf: async (workspaceId) => ({ ...context("yuna"), workspaceId }),
    opening: async () => null,
    runs: () => false,
    judging: () => false,
    stopUnsaved: () => false,
    handsOut: () => true,
    changedFiles: async (sessionId, sinceMs) =>
      this.worktree === null
        ? this.commits
        : turnCommits(async () => this.worktree, sessionId, sinceMs),
    commitsUnknown: (unread) => this.unread.push(unread),
    lastMessage: async (sessionId) => `(read back) ${sessionId}`,
    mentioned: () => undefined,
    unrecorded: () => undefined,
    newItemId: () => id(this.next++),
    landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
    joinFailure: () => null,
    sessionDigest: async (sessionId) => digest(sessionId),
    now: () => at,
  } satisfies WorkRoomPorts;
  room = new WorkRoom(this.ports);

  given(): string {
    const itemId = id(this.next++);
    const move = assignWork(this.ledger, {
      itemId,
      by: agent("yuna"),
      to: agent("haru"),
      parentId: null,
      title: "work",
      doneWhen: "it is finished",
      after: [],
      now: at,
    });
    if (!move.ok) throw new Error(move.code);
    this.ledger = foldWorkLedger(move.events, this.ledger);
    return itemId;
  }
  /** A turn from its call to its end, which with `takenOver` another process judges. */
  async turn(itemId: string, takenOver?: { readonly startedMs: number | null }): Promise<void> {
    const calls = this.calls.length > 0 ? this.calls : await this.room.due();
    const call = calls.find(({ agentId }) => agentId === "agt_haru");
    expect(call).toBeDefined();
    await this.room.began(context("haru"), session("haru"), call!.deliveryId);
    if (takenOver !== undefined) this.room = new WorkRoom(this.ports);
    await this.room.ended(context("haru"), session("haru"), {
      end: { kind: "normal" },
      text: "done for now",
      said: [],
      shown: [],
      background: false,
      startedMs: takenOver?.startedMs ?? null,
    });
    this.calls = await this.room.due();
    expect(this.ledger.records.get(itemId)?.state).toBe("open");
  }
}

describe("a turn end whose commits nobody could read (pli_16a8adf0)", () => {
  it("calls its worker once more, then sends the work up and says why", async () => {
    const host = new Host();
    host.commits = { unknown: "no_worktree" };
    const work = host.given();
    await host.turn(work);
    expect(host.ledger.records.get(work)).toMatchObject({ with: agent("haru"), again: true });
    await host.turn(work);
    expect(host.ledger.records.get(work)).toMatchObject({ with: agent("yuna"), again: false });
    expect(host.ledger.causes.get(work)).toBe("unread");
    const calls = await host.room.due();
    expect(calls.map(({ agentId }) => agentId)).toEqual(["agt_yuna"]);
    expect(calls[0]!.text).toContain(
      "Lervo could not read what haru committed in its last turn, so this work came up to you.",
    );
    const unread = {
      itemId: work,
      agentId: "agt_haru",
      session: digest(session("haru")),
      reason: "no_worktree",
    };
    expect(host.unread).toEqual([unread, unread]);
  });

  it("says only that the last turn could not be read when the one before was read", async () => {
    const host = new Host();
    const work = host.given();
    await host.turn(work);
    expect(host.ledger.records.get(work)).toMatchObject({ with: agent("haru"), again: true });
    host.commits = { unknown: "no_worktree" };
    await host.turn(work);
    expect(host.ledger.records.get(work)?.with).toEqual(agent("yuna"));
    expect(host.ledger.causes.get(work)).toBe("unread");
    expect(host.unread).toHaveLength(1);
    const [call] = await host.room.due();
    expect(call!.text).toContain(
      "Lervo could not read what haru committed in its last turn, so this work came up to you.",
    );
    expect(call!.text).not.toContain("two turns");
  });

  it("sends work up the same way when Git could not say", async () => {
    const host = new Host();
    host.commits = { unknown: "git_unreadable" };
    const work = host.given();
    await host.turn(work);
    await host.turn(work);
    expect(host.ledger.records.get(work)?.with).toEqual(agent("yuna"));
    expect(host.ledger.causes.get(work)).toBe("unread");
  });

  it("still sends work up after two ends that read nothing committed", async () => {
    const host = new Host();
    const work = host.given();
    await host.turn(work);
    await host.turn(work);
    expect(host.ledger.records.get(work)?.with).toEqual(agent("yuna"));
    expect(host.ledger.causes.get(work)).toBe("up");
    const calls = await host.room.due();
    expect(calls[0]!.text).toContain("haru stopped without a result");
    expect(host.unread).toEqual([]);
  });

  it("tells the owner why when such work reaches the owner's list", async () => {
    const host = new Host();
    host.commits = { unknown: "no_worktree" };
    const work = host.given();
    await host.turn(work);
    await host.turn(work);
    const record = host.ledger.records.get(work)!;
    expect(ownerLine(record, host.ledger.causes.get(work))).toBe(
      `- ${work} "work" (Lervo could not read what its worker committed)`,
    );
    expect(ownerLine(record, "up")).toBe(`- ${work} "work" (it stopped)`);
  });
});

describe("a turn whose end a process that did not call it judges, by its real commits (pli_8fc41267)", () => {
  /** A host whose worker's worktree holds one commit made just now. */
  function committed(): Host {
    const root = mkdtempSync(join(tmpdir(), "lervo-taken-over-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
    git("init", "-q");
    writeFileSync(join(root, "a.ts"), "a");
    git("add", "a.ts");
    const author = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    git(...author, "commit", "-q", "-m", "a");
    const host = new Host();
    host.worktree = root;
    return host;
  }

  it.each([
    ["counts a commit made since the turn began", -5_000, false],
    ["does not count a commit from before the turn", 5_000, true],
  ])("%s", async (_name, beganIn, again) => {
    const host = committed();
    const work = host.given();
    await host.turn(work, { startedMs: Date.now() + beganIn });
    expect(host.ledger.records.get(work)).toMatchObject({ with: agent("haru"), again });
    expect(host.unread).toEqual([]);
  });

  it("says that it could not tell when nobody saw the turn begin, not that it brought nothing", async () => {
    const host = committed();
    const work = host.given();
    await host.turn(work, { startedMs: null });
    expect(host.ledger.records.get(work)).toMatchObject({ with: agent("haru"), again: true });
    await host.turn(work, { startedMs: null });
    expect(host.ledger.records.get(work)?.with).toEqual(agent("yuna"));
    expect(host.ledger.causes.get(work)).toBe("unread");
    expect(host.unread.map(({ reason }) => reason)).toEqual(["start_unseen", "start_unseen"]);
  });
});
