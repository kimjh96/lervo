// ADR-1076: a turn that does not end is paused once, so its session starts again on current settings,
// and the same work goes on. The files are real; the room and the provider are said by the test.
import type { HostedDecodedEvent, HostedTurnEnd } from "@lervo/adapter-contract";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { providerSessionDigest } from "../src/hosted-session-events.js";
import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { TurnPauseOffers } from "../src/turn-pause-offers.js";
import { WorkLink, type WorkLinkRoom } from "../src/work-link.js";
import { TurnPauses } from "../src/work-turn-pauses.js";

const SESSION = "3f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f";
const DIGEST = providerSessionDigest("claude", SESSION);
const CALL = `wrk_${"a".repeat(24)}_1`;
const MESSAGE = `msg_${"b".repeat(24)}`;
const OUTDATED = { outdated: true, inTurn: true };
const PAUSED: HostedTurnEnd = { kind: "hook_stopped" };
const ran: HostedDecodedEvent = {
  kind: "item",
  content: { kind: "tool_activity", name: "Bash", status: "succeeded", calls: 1 } as never,
  createdAtMs: 1,
};
const begins: HostedDecodedEvent = { kind: "status", event: "turn_started" };
const context = {
  workspaceId: "wsp_room",
  agentId: "agt_juno",
  sessions: new Map(),
} as unknown as RoomContext;

const homes: string[] = [];
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })));

function home(): NodeJS.ProcessEnv {
  const made = mkdtempSync(resolve(tmpdir(), "lervo-turn-pauses-"));
  homes.push(made);
  return { LERVO_USER_STATE_DIRECTORY: made };
}

function core(environment: NodeJS.ProcessEnv, known: RoomContext | null = context) {
  /** What reached the room, and what the session host was asked to write. */
  const did: string[] = [];
  const given: RoomDelivery[] = [];
  const failures: unknown[] = [];
  const offers = new TurnPauseOffers(environment);
  let ids = 0;
  let readable = true;
  const room = {
    ownerWrote: async (_c: unknown, _s: string, busy: boolean) =>
      void did.push(`owner ${busy ? "busy" : "free"}`),
    began: async (_c: unknown, _s: string, id: string) => void did.push(`began ${id}`),
    ended: async (_c: unknown, _s: string, { end }: { end: { kind: string } }) =>
      void did.push(`ended ${end.kind}`),
    backgroundEnded: async () => undefined,
    stopped: async () => void did.push("stopped"),
    cutOff: async () => undefined,
    reported: async (reports: readonly unknown[]) =>
      reports.map(() => ({ status: "fulfilled", value: false }) as const),
    due: async () => [],
    look: () => ({ next: async () => ({ calls: [], over: { nextAt: null } }) }),
  } as unknown as WorkLinkRoom;
  const contextOf = async () => {
    if (!readable) throw new Error("the launch records cannot be read");
    return known;
  };
  const link = new WorkLink(room, contextOf, {
    now: () => 1,
    schedule: () => () => undefined,
    notice: () => undefined,
    newItemId: () => "pli_1",
    watchRecords: async () => () => undefined,
    pauses: new TurnPauses(
      offers,
      () => String((ids += 1)),
      (error) => failures.push(error),
    ),
  });
  link.watch((turns) => given.push(...turns), { running: [], unknown: [], messageIds: true });
  const output = (
    ends: readonly HostedTurnEnd[],
    tasks: number | null = null,
    events: readonly HostedDecodedEvent[] = [],
  ) => link.output(SESSION, events, ends, tasks);
  return {
    link,
    did,
    given,
    failures,
    output,
    /** What the session's next tool call would do. */
    hook: () => new TurnPauseOffers(environment).take(DIGEST),
    unreadable: () => (readable = false),
    /** A call runs on outdated settings, and a tool of it since the session's decoder opened. */
    runs: async () => {
      link.sent(SESSION, CALL, false);
      await link.opened(SESSION, "claude", OUTDATED);
      await output([], null, [ran]);
      await link.settled();
    },
  };
}

describe("when a running turn is offered a pause", () => {
  it("is offered to one tool call of a turn on outdated settings", async () => {
    const made = core(home());
    await made.runs();
    expect(made.hook()).toBe(true);
    expect(made.hook()).toBe(false);
    expect(made.failures).toEqual([]);
  });

  it.each([
    ["on current settings", { outdated: false, inTurn: true }, context],
    ["of a session without an agent", OUTDATED, null],
  ])("is not offered to a turn %s", async (_name, opening, known) => {
    const made = core(home(), known);
    made.link.sent(SESSION, MESSAGE, true, "Go on", MESSAGE);
    await made.link.opened(SESSION, "claude", opening);
    await made.output([], null, [ran]);
    expect(made.hook()).toBe(false);
  });

  it("is offered only while a turn runs", async () => {
    const made = core(home());
    await made.runs();
    await made.output([{ kind: "normal" }]);
    expect(made.hook()).toBe(false);
    made.link.sent(SESSION, CALL, false);
    expect(made.hook()).toBe(true);
  });

  it("waits until the model has read what was written before the opening", async () => {
    const made = core(home());
    made.link.sent(SESSION, CALL, false);
    await made.link.opened(SESSION, "claude", OUTDATED);
    expect(made.hook()).toBe(false);
    await made.output([], null, [ran]);
    expect(made.hook()).toBe(true);
  });

  it("waits while background work runs, and comes back once it ended", async () => {
    const made = core(home());
    await made.runs();
    await made.output([], 1);
    expect(made.hook()).toBe(false);
    await made.output([], 0);
    expect(made.hook()).toBe(true);
  });

  it("is withdrawn when the owner stops the turn, and when the process ends", async () => {
    const stopped = core(home());
    await stopped.runs();
    await stopped.link.stop(SESSION);
    expect(stopped.hook()).toBe(false);
    const exited = core(home());
    await exited.runs();
    exited.link.exited(SESSION);
    expect(exited.hook()).toBe(false);
  });

  it("does not outlast the core that offered it once the settings are current", async () => {
    const environment = home();
    await core(environment).runs();
    const next = core(environment);
    await next.link.opened(SESSION, "claude", { outdated: false, inTurn: true });
    expect(next.hook()).toBe(false);
  });
});

describe("a turn that Lervo paused", () => {
  async function paused(environment = home()) {
    const made = core(environment);
    await made.runs();
    expect(made.hook()).toBe(true);
    await made.output([PAUSED]);
    await made.link.settled();
    return made;
  }

  it("goes on with a turn of its own, and its work ends only with that", async () => {
    const made = await paused();
    expect(made.given).toMatchObject([
      { deliveryId: "pause_1", workspaceId: "wsp_room", agentId: "agt_juno", sessionId: SESSION },
    ]);
    expect(made.given[0]!.text).toContain("Nothing was cut");
    // The process ends to start again; the work is not cut off by that.
    made.link.exited(SESSION);
    expect(made.link.runs(SESSION)).toBe(true);
    await made.link.opened(SESSION, "claude", { outdated: false, inTurn: false });
    made.link.sent(SESSION, "pause_1", false);
    await made.output([], null, [begins]);
    await made.link.settled();
    expect(made.did).toEqual([`began ${CALL}`]);
    await made.output([{ kind: "normal" }]);
    await made.link.settled();
    expect(made.did).toEqual([`began ${CALL}`, "ended normal"]);
    expect(made.link.runs(SESSION)).toBe(false);
  });

  it("keeps its work through the owner's words that come between", async () => {
    const made = await paused();
    made.link.sent(SESSION, undefined, true, "One more thing", MESSAGE);
    await made.output([], null, [begins]);
    await made.output([{ kind: "normal" }]);
    await made.link.settled();
    expect(made.did).toEqual([`began ${CALL}`, "owner busy"]);
    made.link.sent(SESSION, "pause_1", false);
    await made.output([{ kind: "normal" }]);
    await made.link.settled();
    expect(made.did).toEqual([`began ${CALL}`, "owner busy", "ended normal"]);
  });

  it.each(["returned", "unknown"] as const)(
    "is cut off, so its work is given again, when the turn that goes on is %s",
    async (outcome) => {
      for (const asked of [false, true]) {
        const made = await paused();
        if (asked) made.link.sent(SESSION, "pause_1", false);
        const report = { deliveryId: "pause_1", outcome, code: null, sessionId: SESSION };
        expect(await made.link.reported(report)).toBe(true);
        expect(made.did).toEqual([`began ${CALL}`, "ended cut_off"]);
        expect(made.link.runs(SESSION)).toBe(false);
      }
    },
  );

  it("stays with the written report, and is cut off by a later end of the process", async () => {
    const made = await paused();
    made.link.sent(SESSION, "pause_1", false);
    const report = {
      deliveryId: "pause_1",
      outcome: "written",
      code: null,
      sessionId: SESSION,
    } as const;
    expect(await made.link.reported(report)).toBe(true);
    expect(made.link.runs(SESSION)).toBe(true);
    made.link.exited(SESSION);
    await made.link.settled();
    expect(made.did).toEqual([`began ${CALL}`, "ended cut_off"]);
  });

  it("says nothing more once the owner stops it, and gives the turn back", async () => {
    const made = await paused();
    await made.link.stop(SESSION);
    await made.link.reported({
      deliveryId: "pause_1",
      outcome: "returned",
      code: null,
      sessionId: SESSION,
    });
    await made.link.settled();
    expect(made.did).toEqual([`began ${CALL}`, "stopped"]);
    expect(made.link.runs(SESSION)).toBe(false);
  });

  it("is cut off when another core gives the session its turns by then", async () => {
    const made = core(home());
    await made.runs();
    expect(made.hook()).toBe(true);
    made.link.unwatch();
    await made.output([PAUSED]);
    await made.link.settled();
    expect(made.given).toEqual([]);
    expect(made.did).toEqual([`began ${CALL}`, "ended cut_off"]);
  });

  it("is cut off when its conversation cannot be read", async () => {
    const made = core(home());
    await made.runs();
    made.hook();
    made.unreadable();
    await made.output([PAUSED]);
    expect(made.given).toEqual([]);
    expect(made.link.runs(SESSION)).toBe(false);
  });

  it("is paused once more when the owner's words began another long turn", async () => {
    const made = await paused();
    made.link.sent(SESSION, undefined, true, "One more thing", MESSAGE);
    await made.output([], null, [begins, ran]);
    expect(made.hook()).toBe(true);
    await made.output([PAUSED]);
    await made.link.settled();
    // One turn goes on with all of it.
    expect(made.given).toHaveLength(1);
    expect(made.did).toEqual([`began ${CALL}`, "owner busy"]);
    expect(made.link.runs(SESSION)).toBe(true);
  });

  it("is not paused again before background work ended, nor without end", async () => {
    const made = await paused();
    made.link.sent(SESSION, "pause_1", false);
    await made.output([], null, [ran]);
    expect(made.hook()).toBe(false);
    for (const id of ["pause_2", "pause_3"]) {
      // This core heard of the background work only as it ended.
      await made.output([], 0);
      expect(made.hook()).toBe(true);
      await made.output([PAUSED]);
      expect(made.given.at(-1)!.deliveryId).toBe(id);
      made.link.sent(SESSION, id, false);
      await made.output([], null, [ran]);
    }
    await made.output([], 1);
    await made.output([], 0);
    expect(made.hook()).toBe(false);
  });

  it("goes on although a new core hears its end", async () => {
    const environment = home();
    const before = core(environment);
    await before.runs();
    expect(before.hook()).toBe(true);
    const next = core(environment);
    next.link.watch((turns) => next.given.push(...turns), { running: [SESSION], unknown: [] });
    await next.link.opened(SESSION, "claude", OUTDATED);
    await next.output([PAUSED]);
    expect(next.given).toHaveLength(1);
    expect(next.link.runs(SESSION)).toBe(true);
  });

  it("keeps the pause a call took although background work began in the same step", async () => {
    const made = core(home());
    await made.runs();
    expect(made.hook()).toBe(true);
    await made.output([], 1);
    await made.output([PAUSED]);
    expect(made.given).toHaveLength(1);
  });
});

it("ends as any other turn when a hook of the owner's stopped it", async () => {
  const made = core(home());
  await made.runs();
  await made.output([PAUSED]);
  await made.link.settled();
  expect(made.did).toEqual([`began ${CALL}`, "ended normal"]);
  expect(made.given).toEqual([]);
});
