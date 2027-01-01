import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handWait,
  OWNER,
  pendingWorkCalls,
  type WorkLedger,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { WorkRecordsInactiveError } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import type { TurnReport } from "../src/core-link-turn-push.js";
import type { RoomContext } from "../src/room-delivery.js";
import { ARRIVALS_KEPT, unreadableArrivals, WorkArrivals } from "../src/work-arrivals.js";
import { WorkLink } from "../src/work-link.js";
import { beginning } from "../src/work-messages.js";
import { messageIn } from "../src/work-room-ports.js";
import { deliveryIdOf, WorkRoom, type WorkRoomPorts } from "../src/work-room.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const NOEL = "agt_noel\0wsp_room";
const context = {
  workspaceId: "wsp_room",
  projectId: "prj_one",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId: "agt_noel",
  team: [],
  sessions: new Map([["agt_noel", "s1"]]),
} as unknown as RoomContext;

/** A host whose disk outlives its cores. */
class Host {
  /** What the core does before anything that arrives. */
  first: Promise<void> | null = null;
  ledger: WorkLedger = EMPTY_WORK_LEDGER;
  /** What the provider's transcript shows. */
  readonly transcript = new Set<string>();
  /** Of those, the ones the agent read before it said its turn's last words. */
  readonly answered = new Set<string>();
  /** The last words each read of the transcript was asked about. */
  readonly askedAbout = new Set<string | null>();
  /** Whether Lervo can read the provider's transcript. */
  readable = true;
  readonly shown: string[] = [];
  /** What each notice of no message carries, in the order of `shown`. */
  readonly carried: unknown[] = [];
  /** Each `failed` line: the notice, the try, and the error's message. */
  readonly failures: string[] = [];
  /** What a failing write throws; a plain error without a code when null. */
  writeError: Error | null = null;
  /** What the conversation shows: the same message is one line. */
  readonly lines = new Map<string, string>();
  readonly reports: string[] = [];
  /** The marks of calls no session took, as written: one per record and revision. */
  readonly undelivered: string[] = [];
  /** The number of the turn that goes on after each hook stop; null, Lervo pauses none. */
  goesOn: string | null = null;
  /** How the next writes of records go. */
  write: "works" | "fails" | "hangs" | "inactive" | "writes, then the core stops" = "works";
  /** The Mac's clock, which can go back. */
  now = Date.parse("2026-12-02T10:00:00.000Z");
  private next = 1;

  private constructor(readonly path: string) {}
  static async make(): Promise<Host> {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-arrivals-"));
    roots.push(root);
    return new Host(resolve(root, "work-arrivals.json"));
  }

  private async move(
    decide: Parameters<WorkRoomPorts["move"]>[1],
    providerSessionDigest: string | null | undefined,
  ) {
    if (this.write === "fails") throw this.writeError ?? new Error("busy");
    if (this.write === "inactive") throw new WorkRecordsInactiveError();
    if (this.write === "hangs") return new Promise<never>(() => undefined);
    const move = decide(this.ledger);
    if (move.ok)
      for (const { type, payload } of move.events)
        if (type === "plan.work.undelivered")
          this.undelivered.push(`${payload.itemId}@${payload.revision} ${payload.code}`);
    if (move.ok)
      this.ledger = foldWorkLedger(
        move.events.map(
          ({ type, payload }) =>
            ({
              type,
              payload: {
                ...payload,
                occurredAt: new Date((this.now += 1)).toISOString(),
                ...(type === "plan.work.called" ? { providerSessionDigest } : {}),
              },
            }) as never,
        ),
        this.ledger,
      );
    if (this.write === "writes, then the core stops") return new Promise<never>(() => undefined);
    return move;
  }

  /** A core process. */
  start() {
    const newItemId = () => `pli_${(this.next++).toString(16).padStart(24, "0")}`;
    const ports = {
      roots: async () => ["/repo"],
      ledger: async () => this.ledger,
      move: async (_root, decide, digest) => this.move(decide, digest),
      contextOf: async () => context,
      opening: async () => null,
      joinFailure: () => null,
      note: () => undefined,
      mentioned: () => undefined,
      unrecorded: () => undefined,
      runs: () => false,
      judging: () => false,
      stopUnsaved: () => false,
      handsOut: () => true,
      changedFiles: async () => false,
      landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
      lastMessage: async () => null,
      newItemId,
      sessionDigest: async (sessionId) => `sha256:${sessionId}`,
      now: () => new Date(this.now).toISOString(),
      landedFollows: async () => new Map(),
      unreadable: () => undefined,
    } as WorkRoomPorts;
    const room = new WorkRoom(ports);
    if (this.first !== null) void room.first(() => this.first!);
    const of = async (sessionId: string) =>
      sessionId === "s9" ? { ...context, agentId: "agt_other" } : context;
    return new WorkLink(room, of, {
      now: () => (this.now += 1_000),
      schedule: () => () => undefined,
      watchRecords: async () => () => undefined,
      failed: (code, tries, error) =>
        this.failures.push(`${code} ${tries} ${error instanceof Error ? error.message : "?"}`),
      notice: (_session, code, shown) => {
        if (shown === undefined || !("message" in shown)) {
          this.shown.push(code);
          this.carried.push(shown);
        } else {
          this.shown.push(`${code}: ${shown.text}`);
          this.lines.set(shown.message, shown.text);
        }
      },
      arrivals: new WorkArrivals(this.path, newItemId, (message) => this.reports.push(message)),
      newItemId,
      pauses: {
        opened: () => undefined,
        outdated: () => undefined,
        heard: () => undefined,
        follow: () => undefined,
        ended: () => this.goesOn,
        wentOn: () => undefined,
        exited: () => undefined,
      },
      given: async ({ text }, lastWords) => {
        this.askedAbout.add(lastWords);
        if (!this.readable) return null;
        if (!this.transcript.has(text)) return "absent";
        return this.answered.has(text) && lastWords !== null ? "answered" : "shown";
      },
    });
  }

  /** A core starts and the app asks for turns; nothing runs. Answers the turns it starts. */
  async restart(running: string[] = []) {
    const link = this.start();
    const turns: string[] = [];
    const watch = link.watch((made) => turns.push(...made.map(({ deliveryId }) => deliveryId)), {
      running,
      unknown: [],
    });
    await link.settled();
    return { link, turns, reported: watch.reported };
  }

  async kept(): Promise<string[]> {
    const { left } = new WorkArrivals(
      this.path,
      () => "",
      () => undefined,
    );
    return (await left).map(({ text, unsure }) => (unsure ? `${text} (unsure)` : text));
  }
  async pressed(): Promise<(string | undefined)[]> {
    const { left } = new WorkArrivals(
      this.path,
      () => "",
      () => undefined,
    );
    return (await left).map(({ pressedAt }) => pressedAt);
  }
  get records() {
    return [...this.ledger.records.values()];
  }
  get stopped(): boolean {
    return this.ledger.holds.get(NOEL)?.reason === "stopped";
  }
}
const say = async (link: WorkLink, text: string) => {
  await link.sent("s1", undefined, true, text);
};
const turnEnds = (link: WorkLink) =>
  link.output("s1", [{ kind: "status", event: "turn_finished" }], [{ kind: "normal" }], null);

describe("the owner's messages when a core stops (ADR-0700)", () => {
  it("records what it left, in order and once, when its agent got it", async () => {
    const host = await Host.make();
    host.write = "hangs";
    const stopped = host.start();
    for (const text of ["one", "two"]) await say(stopped, text);
    expect(await host.kept()).toEqual(["one", "two"]);
    expect(host.records).toEqual([]);

    host.write = "works";
    host.transcript.add("one").add("two");
    await host.restart();
    expect(host.ledger.messages.size).toBe(2);
    expect(host.records).toHaveLength(1);
    expect(await host.kept()).toEqual([]);
    expect(host.shown).toEqual([]);
    await host.restart();
    expect(host.ledger.messages.size).toBe(2);
  });

  it("never lets a message from before a stop end it, after a restart", async () => {
    const host = await Host.make();
    const first = host.start();
    host.write = "fails";
    await say(first, "please do this");
    await first.settled();
    expect(host.shown).toEqual(["work_message_unrecorded"]);
    host.write = "works";
    await first.stop("s1");
    expect(host.stopped).toBe(true);

    host.transcript.add("please do this");
    const { turns } = await host.restart();
    expect(host.stopped).toBe(true);
    expect(turns).toEqual([]);
    expect(host.records).toMatchObject([{ with: OWNER, state: "open" }]);

    // Only what the owner writes now ends the stop.
    const { link } = await host.restart();
    await say(link, "go on");
    await link.settled();
    expect(host.stopped).toBe(false);
  });

  it("ends a stop with the next message although the clock went back a minute", async () => {
    const host = await Host.make();
    const first = host.start();
    await first.stop("s1");
    expect(host.stopped).toBe(true);
    host.now -= 60_000;
    const { link } = await host.restart();
    await say(link, "go on");
    await link.settled();
    expect(host.stopped).toBe(false);
    expect(host.records).toMatchObject([{ state: "open", stopped: null }]);
  });

  it("keeps a stop against an older message although the clock went back between them", async () => {
    const host = await Host.make();
    const first = host.start();
    host.write = "fails";
    await say(first, "please do this");
    await first.settled();
    host.write = "works";
    host.now -= 60_000;
    await first.stop("s1");
    host.transcript.add("please do this");
    await host.restart();
    expect(host.stopped).toBe(true);
    expect(host.records).toMatchObject([{ with: OWNER }]);
  });

  it("keeps a stop against a message an earlier core left and could not record again", async () => {
    const host = await Host.make();
    host.write = "fails";
    const first = host.start();
    await say(first, "please do this");
    await first.settled();
    const { link } = await host.restart();
    host.write = "works";
    expect(await link.stop("s1")).toBe(true);
    host.transcript.add("please do this");
    await host.restart();
    expect(host.stopped).toBe(true);
    expect(host.records).toMatchObject([{ with: OWNER }]);
  });

  it("takes a message to another agent for nothing a stop is later than", async () => {
    const host = await Host.make();
    host.write = "fails";
    const first = host.start();
    await first.sent("s9", undefined, true, "for the other");
    await first.settled();
    host.write = "works";
    await first.stop("s1");
    host.transcript.add("for the other");
    await host.restart();
    expect(host.records).toMatchObject([{ with: { agentId: "agt_other" }, stopped: null }]);
  });

  it("saves a stop whose order cannot be kept, and no message left from before ends it", async () => {
    const host = await Host.make();
    const first = host.start();
    host.write = "fails";
    await say(first, "please do this");
    await first.settled();
    host.write = "works";
    await chmod(dirname(host.path), 0o500);
    try {
      expect(await first.stop("s1")).toBe(true);
    } finally {
      await chmod(dirname(host.path), 0o700);
    }
    expect(host.stopped).toBe(true);
    host.transcript.add("please do this");
    const { link } = await host.restart();
    expect(host.stopped).toBe(true);
    expect(host.records).toMatchObject([{ with: OWNER }]);
    await say(link, "go on");
    await link.settled();
    expect(host.stopped).toBe(false);
  });

  it("leaves a file it could not read for a moment where it is, and reads it later", async () => {
    const host = await Host.make();
    host.write = "fails";
    await say(host.start(), "please do this");
    expect(await host.kept()).toEqual(["please do this"]);
    host.write = "works";
    await chmod(host.path, 0o000);
    try {
      const link = host.start();
      expect(await link.stop("s1")).toBe(true);
      await link.settled();
    } finally {
      await chmod(host.path, 0o600);
    }
    expect(await unreadableArrivals(host.path)).toBe(false);
    expect(host.reports).toContain("work_arrivals_unread");
    expect(host.reports).not.toContain("work_arrivals_unreadable");
    expect(await host.kept()).toEqual(["please do this"]);
    // The next start reads it, and its stop still holds against it.
    host.transcript.add("please do this");
    await host.restart();
    expect(host.records).toHaveLength(1);
    expect(host.stopped).toBe(true);
  });

  it("saves a stop when the file of kept messages is broken, and keeps that file", async () => {
    const host = await Host.make();
    await writeFile(host.path, "{");
    const first = host.start();
    expect(await first.stop("s1")).toBe(true);
    expect(host.stopped).toBe(true);
    expect(host.reports).toContain("work_arrivals_unreadable");
    expect(await unreadableArrivals(host.path)).toBe(true);
    await say(first, "go on");
    expect(await host.kept()).toEqual(["go on"]);
    const { link } = await host.restart();
    await link.settled();
    expect(await unreadableArrivals(host.path)).toBe(true);
  });

  it("judges no working agent's message because another agent was stopped first", async () => {
    const host = await Host.make();
    const first = host.start();
    await say(first, "work on this");
    await first.settled();
    const { itemId } = host.records[0]!;
    // The next core hears of the other agent's stop, and of a call, before it hears who works.
    const link = host.start();
    expect(await link.stop("s9")).toBe(true);
    void link.sent("s9", `wrk_${"a".repeat(24)}_1`, false);
    await link.settled();
    expect(host.shown).toEqual([]);
    link.watch(() => undefined, { running: ["s1"], unknown: [] });
    await link.settled();
    expect(host.shown).toEqual([]);
    expect(host.ledger.undelivered.size).toBe(0);
    expect(await host.kept()).toEqual(["work on this"]);
    // Its turn's end is judged for its record.
    const before = host.ledger.records.get(itemId)!.revision;
    host.transcript.add("work on this");
    await turnEnds(link);
    await link.settled();
    expect(host.ledger.records.get(itemId)!.revision).toBeGreaterThan(before);
    expect(await host.kept()).toEqual([]);
  });

  it("keeps a stop pressed before the app said who works against a message left before it", async () => {
    const host = await Host.make();
    host.write = "fails";
    const first = host.start();
    await say(first, "please do this");
    await first.settled();
    host.write = "works";
    host.transcript.add("please do this");
    const link = host.start();
    expect(await link.stop("s1")).toBe(true);
    link.watch(() => undefined, { running: [], unknown: [] });
    await link.settled();
    expect(host.stopped).toBe(true);
    expect(host.records).toMatchObject([{ with: OWNER }]);
  });

  it("shows no line the owner's next message answered before the app said who works", async () => {
    const host = await Host.make();
    host.write = "hangs";
    await say(host.start(), "never given");
    host.write = "works";
    await host.restart();
    expect(host.lines.size).toBe(1);
    host.lines.clear();
    const link = host.start();
    await say(link, "never given");
    link.watch(() => undefined, { running: ["s1"], unknown: [] });
    await link.settled();
    expect(host.lines.size).toBe(0);
  });

  it("lets a later message stand for one that has no record", async () => {
    const host = await Host.make();
    const first = host.start();
    host.write = "fails";
    await say(first, "one");
    await first.settled();
    host.write = "works";
    await say(first, "two");
    await first.settled();
    host.transcript.add("one").add("two");
    await first.stop("s1");
    await host.restart();
    expect(host.stopped).toBe(true);
    expect(host.ledger.messages.size).toBe(1);
    expect(await host.kept()).toEqual([]);
  });

  it("ends a stop with a message written right after it, before the stop was saved", async () => {
    const host = await Host.make();
    const link = host.start();
    void link.stop("s1");
    await say(link, "go on, but differently");
    await link.settled();
    expect(host.ledger.messages.size).toBe(1);
    expect(host.stopped).toBe(false);
  });

  it("does not end a stop with a message that was recorded but not struck", async () => {
    const host = await Host.make();
    const first = host.start();
    host.transcript.add("one");
    await say(first, "one");
    await first.settled();
    await first.stop("s1");
    // The core stops before the turn's end strikes the message.
    const { turns } = await host.restart();
    expect(host.stopped).toBe(true);
    expect(turns).toEqual([]);
  });

  it("records a message once that joined open work, when the core stopped before striking it", async () => {
    const host = await Host.make();
    const first = host.start();
    host.transcript.add("one").add("two");
    await say(first, "one");
    await turnEnds(first);
    await first.settled();
    host.write = "writes, then the core stops";
    await say(first, "two");
    await expect.poll(() => host.ledger.messages.size).toBe(2);
    const { revision } = host.records[0]!;

    host.write = "works";
    await host.restart(["s1"]);
    expect(host.records[0]!.revision).toBe(revision);
    expect(host.ledger.messages.size).toBe(2);
  });

  it("calls nobody for a message no agent got, and shows it with its words", async () => {
    const host = await Host.make();
    host.write = "hangs";
    await say(host.start(), "never given");
    host.write = "works";
    for (let start = 0; start < 3; start += 1) {
      const { turns } = await host.restart();
      expect(turns).toEqual([]);
      expect(pendingWorkCalls(host.ledger, "2027-01-01T00:00:00.000Z")).toEqual([]);
    }
    expect([...host.lines.values()]).toEqual(["never given"]);
    expect([...host.lines.keys()][0]).toMatch(/^msg_[a-f0-9]{24}$/u);
    // Each start finds the message unsure again, and its record unchanged: the mark is written once.
    expect(host.undelivered).toEqual([`${host.records[0]!.itemId}@1 unknown`]);
    expect(await host.kept()).toEqual(["never given (unsure)"]);
    // The owner's list has it too, and the owner's next word takes it up.
    expect(host.ledger.undelivered.get(host.records[0]!.itemId)).toMatchObject({
      code: "unknown",
      final: true,
    });
    const { link } = await host.restart();
    await say(link, "never given");
    expect(await host.kept()).toEqual(["never given"]);
    host.transcript.add("never given");
    await turnEnds(link);
    await link.settled();
    expect(await host.kept()).toEqual([]);
  });

  it("calls nobody either when the record was written before the words were given", async () => {
    const host = await Host.make();
    const first = host.start();
    await say(first, "recorded, not given");
    await first.settled();
    expect(host.records).toHaveLength(1);
    const { turns } = await host.restart();
    expect(turns).toEqual([]);
    expect(host.shown).toEqual(["work_message_unsure: recorded, not given"]);
  });

  it("marks an unsure message final once when only a mark offered again stands for its revision", async () => {
    const host = await Host.make();
    const first = host.start();
    await say(first, "recorded, not given");
    await first.settled();
    const { itemId, revision } = host.records[0]!;
    // A start of its agent's conversation failed: that call is offered again by itself.
    host.ledger = foldWorkLedger(
      [
        {
          type: "plan.work.undelivered",
          payload: {
            itemId,
            revision,
            code: "room_session_unavailable",
            occurredAt: "2026-12-02T10:00:00.500Z",
          },
        } as never,
      ],
      host.ledger,
    );
    await host.restart();
    await host.restart();
    expect(host.undelivered).toEqual([`${itemId}@${revision} unknown`]);
    expect(host.ledger.undelivered.get(itemId)).toMatchObject({ code: "unknown", final: true });
  });

  it("starts the turn again that was cut off while its agent had the words", async () => {
    const host = await Host.make();
    const first = host.start();
    host.transcript.add("one");
    await say(first, "one");
    await first.settled();
    const { turns } = await host.restart();
    expect(turns).toHaveLength(1);
    expect(host.shown).toEqual([]);
  });

  it("shows the message of a session whose process ended before it read it", async () => {
    const host = await Host.make();
    const link = host.start();
    await say(link, "lost");
    await link.settled();
    link.exited("s1");
    await link.settled();
    await link.settled();
    expect(host.shown).toEqual(["work_message_unsure: lost"]);
    expect(pendingWorkCalls(host.ledger, "2027-01-01T00:00:00.000Z")).toEqual([]);
  });

  it("leaves a message alone whose turn still runs, and strikes it when that ends", async () => {
    const host = await Host.make();
    const first = host.start();
    await say(first, "one");
    await first.settled();
    const { link } = await host.restart(["s1"]);
    expect(host.shown).toEqual([]);
    expect(await host.kept()).toEqual(["one"]);
    host.transcript.add("one");
    await turnEnds(link);
    await link.settled();
    expect(await host.kept()).toEqual([]);
  });
});

describe("the file of the owner's messages (ADR-0700)", () => {
  it("keeps no message of a repository whose records are not active", async () => {
    const host = await Host.make();
    host.write = "inactive";
    const link = host.start();
    await say(link, "one");
    await link.settled();
    expect(await host.kept()).toEqual([]);
    expect(host.shown).toEqual(["work_inactive"]);
  });

  it("never drops a kept message for a new one, and tells when the new one has no record", async () => {
    const host = await Host.make();
    host.write = "fails";
    const link = host.start();
    for (let n = 0; n <= ARRIVALS_KEPT; n += 1) await say(link, `message ${n}`);
    await link.settled();
    const kept = await host.kept();
    expect(kept).toHaveLength(ARRIVALS_KEPT);
    expect(kept[0]).toBe("message 0");
    expect(host.reports).toEqual(["work_arrivals_full"]);
    expect(host.shown).toHaveLength(ARRIVALS_KEPT + 1);
  });

  it("keeps one message once that the app gives again by the same number", async () => {
    const host = await Host.make();
    host.write = "fails";
    const link = host.start();
    const number = `msg_${"a".repeat(24)}`;
    for (let given = 0; given < 2; given += 1)
      await link.sent("s1", undefined, true, "one", number);
    await link.settled();
    expect(await host.kept()).toEqual(["one"]);
  });

  it("keeps a message its agent got while its record is still to be written", async () => {
    const host = await Host.make();
    host.write = "fails";
    const { link, reported } = await host.restart();
    const number = `msg_${"b".repeat(24)}`;
    await link.sent("s1", undefined, true, "one", number);
    await reported({ deliveryId: number, sessionId: "s1", outcome: "written" } as TurnReport);
    expect(await host.kept()).toEqual(["one"]);
    host.write = "works";
    host.transcript.add("one");
    await host.restart();
    expect(host.records).toHaveLength(1);
    expect(await host.kept()).toEqual([]);
  });

  it("goes on when the file cannot be read, and says so", async () => {
    const host = await Host.make();
    await writeFile(host.path, "{");
    const link = host.start();
    await say(link, "two");
    await turnEnds(link);
    await link.settled();
    expect(host.records).toHaveLength(1);
    expect(host.reports).toContain("work_arrivals_unreadable");
    expect(await unreadableArrivals(host.path)).toBe(true);
  });
});

describe("what a line shows of a message", () => {
  it("is the beginning of a message too long for the link", async () => {
    const host = await Host.make();
    host.write = "hangs";
    await say(host.start(), "😀 long ".repeat(10_000));
    host.write = "works";
    await host.restart();
    const [line] = host.lines.values();
    expect([...line!].length).toBeLessThanOrEqual(160);
    expect(line!.startsWith("😀 long 😀")).toBe(true);
    expect((await host.kept())[0]).toHaveLength("😀 long ".length * 10_000 + " (unsure)".length);
  });

  it("is never longer than the app takes, and cut between words", () => {
    expect(beginning("  short  ")).toBe("short");
    const words = beginning("word ".repeat(100));
    expect(words).toMatch(/^(word )+word…$/u);
    for (const text of [
      "a".repeat(160),
      "a".repeat(161),
      "가".repeat(257),
      "👩‍👩‍👧‍👦😀".repeat(200),
      `${"x".repeat(150)} ${"y".repeat(5_000_000)}`,
      " \n".repeat(10) + "줄\n".repeat(400),
    ]) {
      const shown = beginning(text);
      expect([...shown].length).toBeLessThanOrEqual(160);
      expect(Buffer.from(shown).toString()).toBe(shown);
    }
    expect(beginning("a".repeat(160))).toHaveLength(160);
    expect(beginning("a".repeat(161))).toBe(`${"a".repeat(159)}…`);
  });
});

describe("whether a transcript shows the owner's message", () => {
  const said = async function* (text: string, at: string, kind = "user_message") {
    yield { content: { kind, text }, createdAtMs: Date.parse(at) } as never;
  };
  const at = "2026-12-02T10:00:00.000Z";
  const asked = { saidAt: at, text: "그대로진행해요", lastWords: null };

  it("takes the owner's same words from before for another message", async () => {
    expect(
      await messageIn(said("그대로진행해요", "2026-12-02T10:00:01.000Z"), {
        ...asked,
        text: "그대로진행해요 ",
      }),
    ).toBe("shown");
    expect(await messageIn(said("그대로진행해요", "2026-12-02T09:00:00.000Z"), asked)).toBe(
      "absent",
    );
    expect(await messageIn(said("그대로진행해요", at, "agent_message"), asked)).toBe("absent");
    expect(await messageIn(said("다른 말", at), asked)).toBe("absent");
  });

  it("says a turn answered it only when the turn's last words stand after it (ADR-1085)", async () => {
    const owner = ["user_message", asked.text] as const;
    const words = ["agent_message", "다 했어요."] as const;
    const progress = ["agent_message", "보고 있어요."] as const;
    const shown = async (lines: readonly (readonly [string, string])[], lastWords = "다 했어요.") =>
      messageIn(
        (async function* () {
          // A message that joined a turn keeps the time it came, before the words it stands behind.
          for (const [kind, text] of lines)
            yield { content: { kind, text }, createdAtMs: Date.parse(at) } as never;
        })(),
        { ...asked, lastWords },
      );
    expect(await shown([progress, owner, progress, words])).toBe("answered");
    // The next turn began with it: the turn that ended never read it.
    expect(await shown([words, owner])).toBe("shown");
    expect(await shown([words, owner, progress])).toBe("shown");
    expect(await shown([progress, words])).toBe("absent");
  });
});

describe("a message that joined a turn for other work (ADR-1085)", () => {
  /** Noel works on Yuna's work when the owner writes "one", which joins that turn. */
  async function joined() {
    const host = await Host.make();
    const by = { kind: "agent", agentId: "agt_yuna", workspaceId: "wsp_room" } as const;
    const to = { kind: "agent", agentId: "agt_noel", workspaceId: "wsp_room" } as const;
    const itemId = `pli_${"e".repeat(24)}`;
    const given = assignWork(host.ledger, {
      itemId,
      by,
      to,
      title: "work",
      doneWhen: "it is finished",
      after: [],
      now: "2026-12-02T09:00:00.000Z",
    });
    if (!given.ok) throw new Error(given.code);
    host.ledger = foldWorkLedger(given.events, host.ledger);
    const { link } = await host.restart();
    await link.sent("s1", deliveryIdOf({ itemId, revision: 1 }), false);
    await link.settled();
    await say(link, "one");
    await link.settled();
    const root = [...host.ledger.messages.values()][0]!.itemId;
    const wait = handWait(host.ledger, {
      itemId: root,
      agent: to,
      on: "time",
      now: "2026-12-02T11:00:00.000Z",
      until: "2026-12-02T20:00:00.000Z",
    });
    if (!wait.ok) throw new Error(wait.code);
    host.ledger = foldWorkLedger(wait.events, host.ledger);
    const ends = async (words: string) => {
      const message = { kind: "agent_message", text: words } as const;
      await link.output(
        "s1",
        [
          { kind: "item", content: message, createdAtMs: host.now },
          { kind: "status", event: "turn_finished" },
        ],
        [{ kind: "normal" }],
        null,
      );
      await link.settled();
    };
    const called = () =>
      pendingWorkCalls(host.ledger, "2026-12-02T12:00:00.000Z").map((call) => call.itemId);
    /** Lervo pauses the turn, its process starts again, and the turn goes on (ADR-1076). */
    const pauses = async () => {
      host.goesOn = "pause_1";
      await link.output(
        "s1",
        [{ kind: "status", event: "turn_finished" }],
        [{ kind: "hook_stopped" }],
        null,
      );
      await link.settled();
      host.goesOn = null;
      link.exited("s1");
      await link.sent("s1", "pause_1", false);
      await link.settled();
    };
    return { host, root, ends, called, pauses };
  }

  it("is not given again once that turn answered it, and its wait stands", async () => {
    const { host, root, ends, called } = await joined();
    host.transcript.add("one");
    host.answered.add("one");
    await ends("Done with both.");
    expect(host.askedAbout).toContain("Done with both.");
    expect(called()).not.toContain(root);
    expect(await host.kept()).toEqual([]);
  });

  it("is not given again when a pause of that turn came between it and the answer", async () => {
    const { host, root, ends, called, pauses } = await joined();
    host.transcript.add("one");
    host.answered.add("one");
    await pauses();
    expect(await host.kept()).toEqual([]);
    expect(host.shown).toEqual([]);
    await ends("Done with both.");
    expect(called()).not.toContain(root);
  });

  it("is given after a paused turn that ended without an answer to it", async () => {
    const { host, root, ends, called, pauses } = await joined();
    host.transcript.add("one");
    await pauses();
    await ends("Done with the work.");
    expect(called()).toContain(root);
  });

  it("is given after that turn when its answer did not come after the message", async () => {
    const { host, root, ends, called } = await joined();
    host.transcript.add("one");
    await ends("Done with the work.");
    expect(called()).toContain(root);
  });

  it("is given after that turn when no transcript can be read", async () => {
    const { host, root, ends, called } = await joined();
    host.readable = false;
    await ends("Done with the work.");
    expect(called()).toContain(root);
  });
});

describe("the number of a message (ADR-0700)", () => {
  const number = (letter: string) => `msg_${letter.repeat(24)}`;
  const says = async (link: WorkLink, text: string, letter: string) => {
    await link.sent("s1", undefined, true, text, number(letter));
    await link.settled();
  };
  const report = (
    watch: ReturnType<WorkLink["watch"]>,
    letter: string,
    outcome: "written" | "returned" | "unknown",
  ) =>
    watch.reported({
      deliveryId: number(letter),
      outcome,
      sessionId: "s1",
      code: outcome === "written" ? null : "owner_stopped",
    });
  async function started() {
    const host = await Host.make();
    const link = host.start();
    const watch = link.watch(() => undefined, { running: [], unknown: [], messageIds: true });
    await link.settled();
    return { host, link, watch };
  }

  it("is the record's own, and keeps the words until the transcript shows the agent read them", async () => {
    const { host, link, watch } = await started();
    await says(link, "one", "a");
    expect(host.records.map(({ itemId }) => itemId)).toEqual([`pli_${"a".repeat(24)}`]);
    expect(await host.kept()).toEqual(["one"]);
    // Written to the agent's input, and a turn ended, before its agent read them (pli_dc4b6f0c).
    expect(await report(watch, "a", "written")).toBe(true);
    await turnEnds(link);
    await link.settled();
    expect(await host.kept()).toEqual(["one"]);
    host.transcript.add("one");
    await turnEnds(link);
    await link.settled();
    expect(await host.kept()).toEqual([]);
  });

  it("takes a turn's end for the message when its provider keeps no transcript Lervo can read", async () => {
    const { host, link, watch } = await started();
    host.readable = false;
    await says(link, "one", "a");
    await report(watch, "a", "written");
    await turnEnds(link);
    await link.settled();
    expect(await host.kept()).toEqual([]);
    link.exited("s1");
    await link.settled();
    await link.settled();
    expect(host.shown).toEqual([]);
    expect(host.undelivered).toEqual([]);
  });

  it("is unsure of a message whose process ended before its turn did, with no transcript Lervo can read", async () => {
    const { host, link, watch } = await started();
    host.readable = false;
    await says(link, "one", "a");
    const { itemId, revision } = host.records[0]!;
    await report(watch, "a", "written");
    link.exited("s1");
    await link.settled();
    await link.settled();
    // Nothing shows whether its agent read it: it is unsure, never taken as given.
    expect(host.shown).toEqual(["work_message_unsure: one"]);
    expect(host.undelivered).toEqual([`${itemId}@${revision} unknown`]);
    expect(await host.kept()).toEqual(["one (unsure)"]);
  });

  it("calls nobody for a message written to its agent's input that its process ended without reading", async () => {
    const { host, link, watch } = await started();
    await says(link, "one", "a");
    const { itemId, revision } = host.records[0]!;
    // Its words went to the agent's input, and its process ended before reading them.
    await report(watch, "a", "written");
    link.exited("s1");
    await link.settled();
    await link.settled();
    expect(host.shown).toEqual(["work_message_unsure: one"]);
    expect(host.undelivered).toEqual([`${itemId}@${revision} unknown`]);
    expect(pendingWorkCalls(host.ledger, "2027-01-01T00:00:00.000Z")).toEqual([]);
    expect(await host.kept()).toEqual(["one (unsure)"]);
  });

  it("calls nobody for a message that joined its record's running turn, whose end gave it again, and its process ended without reading", async () => {
    for (const readable of [true, false]) {
      const { host, link, watch } = await started();
      await says(link, "one", "a");
      await report(watch, "a", "written");
      host.transcript.add("one");
      // The owner writes again while the turn runs: the message joins the turn's own record.
      await says(link, "two", "b");
      await report(watch, "b", "written");
      const { itemId, revision: joined } = host.records[0]!;
      await turnEnds(link);
      await link.settled();
      const { revision } = host.records[0]!;
      expect(revision).toBeGreaterThan(joined);
      host.readable = readable;
      link.exited("s1");
      await link.settled();
      await link.settled();
      expect(host.shown).toEqual(["work_message_unsure: two"]);
      // A transcript Lervo cannot read says nothing of the message, and the turn's end stands.
      expect(host.undelivered).toEqual(readable ? [`${itemId}@${revision} unknown`] : []);
      expect(pendingWorkCalls(host.ledger, "2027-01-01T00:00:00.000Z").length).toBe(
        readable ? 0 : 1,
      );
    }
  });

  it("finds the whole message, and when the owner pressed Send, while it is kept", async () => {
    const { host, link, watch } = await started();
    const long = "words ".repeat(1_000);
    await link.sent("s1", undefined, true, long, number("a"), Date.parse("2026-12-02T12:00:00Z"));
    await link.settled();
    expect(await link.message(number("a"))).toBe(long);
    expect(await link.message(number("b"))).toBeNull();
    expect(await link.message(`pli_${"a".repeat(24)}`)).toBeNull();
    expect(await host.pressed()).toEqual(["2026-12-02T12:00:00.000Z"]);
    await report(watch, "a", "written");
    expect(await link.message(number("a"))).toBe(long);
    host.transcript.add(long);
    await turnEnds(link);
    await link.settled();
    expect(await link.message(number("a"))).toBeNull();
  });

  it("takes back what a message made that no agent got, and keeps the stop", async () => {
    const { host, link, watch } = await started();
    await says(link, "one", "a");
    await link.stop("s1");
    await report(watch, "a", "returned");
    expect(host.records.map(({ state }) => state)).toEqual(["cancelled"]);
    expect(host.stopped).toBe(true);
    expect(await host.kept()).toEqual([]);
    expect(host.shown).toEqual([]);
  });

  it.each(["before", "after"] as const)(
    "judges the next message's turn as its own, told %s its end",
    async (when) => {
      const { host, link, watch } = await started();
      await says(link, "one", "a");
      await link.stop("s1");
      await says(link, "two", "b");
      if (when === "before") await report(watch, "a", "returned");
      await turnEnds(link);
      if (when === "after") await report(watch, "a", "returned");
      await link.settled();
      // The turn of the second message ended with no result, so its work is given once more.
      expect(host.records.filter(({ state }) => state === "open")).toEqual([
        expect.objectContaining({ again: true }),
      ]);
      expect(link.runs("s1")).toBe(false);
      expect(host.stopped).toBe(false);
    },
  );

  it("shows the owner a message of which nobody can tell, and calls nobody for it", async () => {
    const { host, link, watch } = await started();
    await says(link, "one", "a");
    await report(watch, "a", "unknown");
    expect(host.shown).toEqual(["work_message_unsure: one"]);
    expect(await host.kept()).toEqual(["one (unsure)"]);
    expect((await host.restart()).turns).toEqual([]);
  });
});

describe("a number the app tells of again (ADR-0700)", () => {
  const number = `msg_${"a".repeat(24)}`;
  const numbered = { running: [], unknown: [], messageIds: true };
  const says = async (link: WorkLink) => {
    await link.sent("s1", undefined, true, "one", number);
    await link.settled();
  };
  async function coreEndsAfterKeeping(write: Host["write"]) {
    const host = await Host.make();
    host.write = write;
    const first = host.start();
    first.watch(() => undefined, numbered);
    await first.sent("s1", undefined, true, "one", number);
    expect(await host.kept()).toEqual(["one"]);
    host.write = "works";
    return host;
  }

  it.each(["hangs", "writes, then the core stops"] as const)(
    "is given anew by a core that follows one that %s, and its turn's end counts",
    async (write) => {
      const host = await coreEndsAfterKeeping(write);
      const link = host.start();
      link.watch(() => undefined, numbered);
      await says(link);
      expect(host.shown).toEqual([]);
      expect(await host.kept()).toEqual(["one"]);
      expect(host.records).toHaveLength(1);
      host.transcript.add("one");
      await turnEnds(link);
      await link.settled();
      expect(host.records).toEqual([expect.objectContaining({ again: true })]);
      expect(await host.kept()).toEqual([]);
    },
  );

  it("is judged after what the app says of it", async () => {
    const host = await coreEndsAfterKeeping("writes, then the core stops");
    const link = host.start();
    expect(
      await link.reported({
        deliveryId: number,
        outcome: "returned",
        sessionId: "s1",
        code: "session_ended",
      }),
    ).toBe(true);
    link.watch(() => undefined, numbered);
    await link.settled();
    expect(host.shown).toEqual([]);
    expect(await host.kept()).toEqual([]);
    expect(host.records.map(({ state }) => state)).toEqual(["cancelled"]);
  });
});

describe("a stop pressed while repositories are raised (ADR-0700)", () => {
  it("is kept, and holds once they are", async () => {
    const host = await Host.make();
    let raised = () => {};
    host.first = new Promise<void>((settle) => (raised = settle));
    const link = host.start();
    const stop = link.stop("s1");
    expect(host.stopped).toBe(false);
    raised();
    expect(await stop).toBe(true);
    expect(host.stopped).toBe(true);
  });

  it("is told as not saved when a repository could not be raised, so the app keeps it", async () => {
    const host = await Host.make();
    host.write = "inactive";
    const link = host.start();
    expect(await link.stop("s1")).toBe(false);
    expect(host.shown).toEqual(["work_inactive"]);
    // Raised at the next start, the stop the app tells of again is saved.
    host.write = "works";
    expect(await host.start().stop("s1")).toBe(true);
    expect(host.stopped).toBe(true);
  });
});

describe("a message that could not be recorded and was then given (ADR-0700)", () => {
  const number = `msg_${"a".repeat(24)}`;
  const written: TurnReport = {
    deliveryId: number,
    outcome: "written",
    sessionId: "s1",
    code: null,
  };
  const itemId = `pli_${"a".repeat(24)}`;

  /** A core that cannot write the record of the owner's message. */
  async function unrecorded(host: Host): Promise<WorkLink> {
    host.write = "fails";
    const link = host.start();
    await link.sent("s1", undefined, true, "please do this", number);
    await link.settled();
    expect(host.shown).toEqual(["work_message_unrecorded"]);
    expect(host.records).toEqual([]);
    return link;
  }

  it("shows and logs why one left on disk could not be recorded at the next start, and when no code says why (pli_13092416)", async () => {
    for (const [error, carried, line] of [
      [
        Object.assign(new Error("database is locked"), { code: "work_store_busy" }),
        { code: "work_store_busy" },
        "work_message_unrecorded 1 database is locked",
      ],
      [null, undefined, "work_message_unrecorded 1 busy"],
    ] as const) {
      const host = await Host.make();
      await unrecorded(host);
      const before = host.failures.length;
      host.writeError = error;
      host.transcript.add("please do this");
      await host.restart();
      expect(host.shown).toEqual(["work_message_unrecorded", "work_message_unrecorded"]);
      expect(host.carried.at(-1)).toEqual(carried);
      expect(host.failures.slice(before)).toEqual([line]);
      expect(await host.kept()).toEqual(["please do this"]);
    }
  });

  it("stays on disk when the same core hears that it was given, and is recorded at the next start", async () => {
    const host = await Host.make();
    const first = await unrecorded(host);
    expect(await first.reported(written)).toBe(true);
    await turnEnds(first);
    first.exited("s1");
    await first.settled();
    expect(await host.kept()).toEqual(["please do this"]);
    host.write = "works";
    host.transcript.add("please do this");
    await host.restart();
    expect([...host.ledger.messages.keys()]).toEqual([itemId]);
    expect(await host.kept()).toEqual([]);
  });

  it.each(["before it asks for turns", "after it asks for turns"])(
    "is recorded once when the next core hears that it was given, %s",
    async (when) => {
      const host = await Host.make();
      await unrecorded(host);
      host.write = "works";
      const link = host.start();
      const watch = () => link.watch(() => undefined, { running: ["s1"], unknown: [] });
      if (when.startsWith("after")) watch();
      expect(await link.reported(written)).toBe(true);
      if (when.startsWith("before")) watch();
      await link.settled();
      expect([...host.ledger.messages.keys()]).toEqual([itemId]);
      host.transcript.add("please do this");
      await turnEnds(link);
      await link.settled();
      expect(await host.kept()).toEqual([]);
      await host.restart();
      expect(host.ledger.messages.size).toBe(1);
    },
  );

  it.each(["before it asks for turns", "after it asks for turns"])(
    "stays on disk while its record still cannot be written, heard %s",
    async (when) => {
      const host = await Host.make();
      await unrecorded(host);
      const link = host.start();
      const watch = () => link.watch(() => undefined, { running: ["s1"], unknown: [] });
      if (when.startsWith("after")) watch();
      await link.reported(written);
      if (when.startsWith("before")) watch();
      await turnEnds(link);
      await link.settled();
      expect(await host.kept()).toEqual(["please do this"]);
      host.write = "works";
      host.transcript.add("please do this");
      await host.restart();
      expect([...host.ledger.messages.keys()]).toEqual([itemId]);
      expect(await host.kept()).toEqual([]);
    },
  );

  it("is struck, and not shown again, when a core before marked it unsure", async () => {
    const host = await Host.make();
    const first = host.start();
    await first.sent("s1", undefined, true, "please do this", number);
    await first.settled();
    expect(host.ledger.messages.size).toBe(1);
    // The next core finds no sign that its agent got it.
    await host.restart();
    expect(await host.kept()).toEqual(["please do this (unsure)"]);
    const shown = host.shown.length;
    const link = host.start();
    expect(await link.reported(written)).toBe(true);
    await link.settled();
    expect(host.shown).toHaveLength(shown);
    expect(await host.kept()).toEqual(["please do this (unsure)"]);
    host.transcript.add("please do this");
    await turnEnds(link);
    await link.settled();
    expect(host.shown).toHaveLength(shown);
    expect(await host.kept()).toEqual([]);
    expect(host.ledger.messages.size).toBe(1);
  });

  /** A message whose record could not be written, and that the app said it may not have given. */
  async function unsureUnrecorded(host: Host): Promise<void> {
    const first = await unrecorded(host);
    const unknown: TurnReport = { ...written, outcome: "unknown" };
    expect(await first.reported(unknown)).toBe(true);
    await first.settled();
    expect(await host.kept()).toEqual(["please do this (unsure)"]);
    expect(host.records).toEqual([]);
    host.write = "works";
  }

  it("is recorded once when the next core hears that an unsure one was given after all", async () => {
    const host = await Host.make();
    await unsureUnrecorded(host);
    const shown = host.shown.length;
    const link = host.start();
    expect(await link.reported(written)).toBe(true);
    await link.settled();
    expect([...host.ledger.messages.keys()]).toEqual([itemId]);
    expect(host.shown).toHaveLength(shown);
    host.transcript.add("please do this");
    await turnEnds(link);
    await link.settled();
    expect(await host.kept()).toEqual([]);
  });

  it("is recorded once, and still shown as unsure, when the next core hears nothing of it", async () => {
    const host = await Host.make();
    await unsureUnrecorded(host);
    const { turns } = await host.restart();
    expect([...host.ledger.messages.keys()]).toEqual([itemId]);
    // Nobody knows whether its agent got it, so nobody is given it again: as when it was recorded.
    expect(turns).toEqual([]);
    expect(pendingWorkCalls(host.ledger, "2027-01-01T00:00:00.000Z")).toEqual([]);
    expect(host.ledger.undelivered.get(itemId)).toMatchObject({ code: "unknown" });
    expect(host.shown.at(-1)).toBe("work_message_unsure: please do this");
    expect(await host.kept()).toEqual(["please do this (unsure)"]);
    const calls = [...host.ledger.called.values()].reduce((a, b) => a + b, 0);
    await host.restart();
    expect(host.ledger.messages.size).toBe(1);
    expect([...host.ledger.called.values()].reduce((a, b) => a + b, 0)).toBe(calls);
  });

  it("stays unsure on disk while its record still cannot be written", async () => {
    const host = await Host.make();
    await unsureUnrecorded(host);
    host.write = "fails";
    const link = host.start();
    await link.reported(written);
    await link.settled();
    expect(await host.kept()).toEqual(["please do this (unsure)"]);
    host.write = "works";
    await host.restart();
    expect([...host.ledger.messages.keys()]).toEqual([itemId]);
  });

  // pli_36dcd04d: a core's queue stalled after the words went to a busy session; that session ended,
  // and the app started again with its session host. The new host told the next core the words were
  // written, before it asked for turns and with no turn running. The core waited for an end of that
  // session, which no process here would ever send, and called the record meanwhile without them.
  describe.each(["before it asks for turns", "after it asks for turns"])(
    "when the next core hears it was written to a session whose turn no longer runs, %s",
    (when) => {
      async function hear(host: Host): Promise<WorkLink> {
        host.write = "hangs";
        await host.start().sent("s1", undefined, true, "what are you doing?", number);
        host.write = "works";
        const link = host.start();
        const watch = () => link.watch(() => undefined, { running: [], unknown: [] });
        if (when.startsWith("after")) watch();
        expect(await link.reported(written)).toBe(true);
        if (when.startsWith("before")) watch();
        await link.settled();
        return link;
      }

      it("calls nobody for it when its transcript does not show it, and shows it with its words", async () => {
        const host = await Host.make();
        await hear(host);
        expect([...host.ledger.messages.keys()]).toEqual([itemId]);
        expect(host.undelivered).toEqual([`${itemId}@1 unknown`]);
        expect(pendingWorkCalls(host.ledger, "2027-01-01T00:00:00.000Z")).toEqual([]);
        expect(host.lines.get(number)).toBe("what are you doing?");
        expect(await host.kept()).toEqual(["what are you doing? (unsure)"]);
      });

      it("strikes it when its transcript shows it", async () => {
        const host = await Host.make();
        host.transcript.add("what are you doing?");
        await hear(host);
        expect(host.undelivered).toEqual([]);
        expect(host.shown).toEqual([]);
        expect(await host.kept()).toEqual([]);
      });
    },
  );

  it("calls nobody twice when the next core recorded it before it heard that it was given", async () => {
    const host = await Host.make();
    await unrecorded(host);
    host.write = "works";
    host.transcript.add("please do this");
    const link = host.start();
    link.watch(() => undefined, { running: [], unknown: [] });
    await link.settled();
    const calls = () => [...host.ledger.called.values()].reduce((a, b) => a + b, 0);
    const before = calls();
    expect(host.ledger.messages.size).toBe(1);
    await link.reported(written);
    await link.settled();
    expect(calls()).toBe(before);
    expect(host.ledger.messages.size).toBe(1);
  });

  it("keeps a stop pressed after it, when the next core records it", async () => {
    const host = await Host.make();
    const first = await unrecorded(host);
    host.write = "works";
    expect(await first.stop("s1")).toBe(true);
    const link = host.start();
    await link.reported(written);
    link.watch(() => undefined, { running: [], unknown: [] });
    await link.settled();
    expect(host.stopped).toBe(true);
    expect(host.records).toMatchObject([{ with: OWNER }]);
  });
});
