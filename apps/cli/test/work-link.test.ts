import type { HostedDecodedEvent, HostedTurnEnd } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { WatchedSessions } from "../src/core-link-turn-push.js";
import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { WorkLink, type WorkLinkRoom } from "../src/work-link.js";

const context = (sessionId: string) =>
  ({
    workspaceId: "wsp_room",
    agentId: `agt_${sessionId}`,
    sessions: new Map(),
  }) as unknown as RoomContext;
const turn = (n: number): RoomDelivery => ({
  deliveryId: `wrk_${n}`,
  workspaceId: "wsp_room",
  agentId: "agt_juno",
  sessionId: null,
  text: "work",
});
const said = (text: string): HostedDecodedEvent => ({
  kind: "item",
  content: { kind: "agent_message", text } as never,
  createdAtMs: 1,
});
const finished: HostedDecodedEvent = { kind: "status", event: "turn_finished" };
const CALL = `wrk_${"a".repeat(24)}_1`;
const NONE: WatchedSessions = { running: [], unknown: [] };

function link(options: { due?: RoomDelivery[]; resetAt?: string | null } = {}) {
  const did: string[] = [];
  let due = options.due ?? [];
  const room: WorkLinkRoom = {
    ownerWrote: async (_c, sessionId, busy) =>
      void did.push(`owner ${sessionId} ${busy ? "busy" : "free"}`),
    began: async (_c, sessionId, deliveryId) => void did.push(`began ${sessionId} ${deliveryId}`),
    ended: async (_c, sessionId, { end, text, background }) => {
      did.push(
        `ended ${sessionId} ${end.kind} ${text ?? "-"} ${background ? "background" : "done"}`,
      );
      return due;
    },
    backgroundEnded: async (_c, sessionId) => {
      did.push(`background ${sessionId}`);
      return due;
    },
    stopped: async (_c) => void did.push("stopped"),
    cutOff: async ({ running }) => {
      did.push(`cutOff ${running.join(",")}`);
      return due;
    },
    reported: async ({ deliveryId }) => deliveryId === "wrk_1",
    due: async () => due,
    nextReset: async () => options.resetAt ?? null,
  };
  const timers: { at: number; run: () => void }[] = [];
  const made = new WorkLink(room, async (sessionId) => context(sessionId), {
    now: () => Date.parse("2026-12-02T10:00:00.000Z"),
    schedule: (run, delayMs) => {
      const timer = { at: delayMs, run };
      timers.push(timer);
      return () => timers.splice(timers.indexOf(timer), 1);
    },
    watchRecords: async (changed) => {
      records = changed;
      return () => undefined;
    },
  });
  let records: () => void = () => undefined;
  const end = (
    sessionId: string,
    ends: HostedTurnEnd[],
    events: HostedDecodedEvent[],
    tasks: number | null = null,
  ) => made.output(sessionId, events, ends, tasks);
  return {
    made,
    did,
    timers,
    end,
    change: () => records(),
    setDue: (next: RoomDelivery[]) => (due = next),
  };
}

describe("a session's turns and the work room (ADR-0700)", () => {
  it("tells the owner's message from a call, and whether a turn was running", async () => {
    const { made, did } = link();
    made.sent("juno", undefined, true);
    await made.settled();
    made.sent("juno", undefined, true);
    made.sent("juno", CALL, false);
    made.sent("juno", "dlv_old", false);
    await made.settled();
    expect(did).toEqual(["owner juno free", "owner juno busy", `began juno ${CALL}`]);
  });

  it("passes on how a turn ended, its last message, and the calls that may go out", async () => {
    const { end, did } = link({ due: [turn(1)] });
    expect(await end("juno", [], [said("first")])).toEqual([]);
    expect(await end("juno", [{ kind: "normal" }], [said("last"), finished])).toEqual([turn(1)]);
    expect(did).toEqual(["ended juno normal last done"]);
    await end("juno", [{ kind: "limited", until: null }], [finished]);
    expect(did.at(-1)).toBe("ended juno limited - done");
  });

  it("knows what still runs behind a turn, and when that has ended", async () => {
    const { end, did } = link();
    await end("juno", [], [], 2);
    await end("juno", [{ kind: "normal" }], [said("x"), finished]);
    expect(did).toEqual(["ended juno normal x background"]);
    await end("juno", [], [], 1);
    await end("juno", [], [], 0);
    expect(did.at(-1)).toBe("background juno");
    expect(did).toHaveLength(2);
  });

  it("holds the owner's stop at once, with or without a running turn, and ends it once", async () => {
    const { made, end, did } = link();
    made.sent("juno", undefined, true);
    made.interrupted("juno");
    await made.settled();
    expect(did).toEqual(["owner juno free", "stopped"]);
    await end("juno", [{ kind: "stopped" }], [finished]);
    expect(did.at(-1)).toBe("ended juno stopped - done");
  });

  it("takes a turn whose process ended for a cut off one, and a session without a turn for nothing", async () => {
    const { made, did } = link();
    made.sent("juno", CALL, false);
    made.exited("juno");
    made.exited("orin");
    await made.settled();
    expect(did).toEqual([`began juno ${CALL}`, "ended juno cut_off - done"]);
  });
});

describe("turns the core starts by itself (ADR-0700)", () => {
  it("sends what is due when the app asks, and what becomes due later", async () => {
    const { made, did, change, setDue } = link({ due: [turn(1)] });
    const sent: RoomDelivery[][] = [];
    const watch = made.watch((turns) => sent.push([...turns]), { ...NONE, running: ["juno"] });
    await made.settled();
    expect(did).toEqual(["cutOff juno"]);
    expect(sent).toEqual([[turn(1)]]);
    setDue([turn(2)]);
    change();
    await made.settled();
    expect(sent).toEqual([[turn(1)], [turn(2)]]);
    expect(
      await watch.reported({ deliveryId: "wrk_1", outcome: "written", sessionId: "s", code: null }),
    ).toBe(true);
    expect(
      await watch.reported({ deliveryId: "wrk_9", outcome: "written", sessionId: "s", code: null }),
    ).toBe(false);
    watch.stop();
    change();
    await made.settled();
    expect(sent).toHaveLength(2);
  });

  it("sends them through the answer to a session only while no app asked", async () => {
    const { made, end } = link({ due: [turn(1)] });
    expect(await end("juno", [{ kind: "normal" }], [finished])).toEqual([turn(1)]);
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), NONE);
    await made.settled();
    expect(await end("juno", [{ kind: "normal" }], [finished])).toEqual([]);
    expect(sent).toEqual([[turn(1)], [turn(1)]]);
  });

  it("waits with one timer for the reset a provider named, and with none otherwise", async () => {
    const { made, timers, setDue } = link({ resetAt: "2026-12-02T13:00:00.000Z" });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), NONE);
    await made.settled();
    expect(timers.map(({ at }) => at)).toEqual([3 * 60 * 60 * 1000]);
    setDue([turn(3)]);
    timers[0]!.run();
    await made.settled();
    expect(sent).toEqual([[turn(3)]]);
    const none = link();
    none.made.watch(() => undefined, NONE);
    await none.made.settled();
    expect(none.timers).toEqual([]);
  });
});
