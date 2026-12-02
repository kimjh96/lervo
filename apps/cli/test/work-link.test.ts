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
const begins: HostedDecodedEvent = { kind: "status", event: "turn_started" };
const CALL = `wrk_${"a".repeat(24)}_1`;
const NONE: WatchedSessions = { running: [], unknown: [] };

function link(
  options: {
    due?: RoomDelivery[];
    resetAt?: string | null;
    failing?: number;
    ownerFails?: number;
    ownerError?: Error;
  } = {},
) {
  const did: string[] = [];
  let failing = options.failing ?? 0;
  let ownerFails = options.ownerFails ?? 0;
  const notices: string[] = [];
  let due = options.due ?? [];
  const room: WorkLinkRoom = {
    messageNotGiven: async () => undefined,
    messageReturned: async (_c, _s, messageId) => void did.push(`returned ${messageId}`),
    ownerWrote: async (_c, sessionId, busy) => {
      did.push(`owner ${sessionId} ${busy ? "busy" : "free"}`);
      if (options.ownerError) throw options.ownerError;
      if (ownerFails > 0) {
        ownerFails -= 1;
        throw new Error("the store cannot be written");
      }
    },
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
    stopped: async (_c) => {
      did.push("stopped");
      if (failing > 0) {
        failing -= 1;
        throw new Error("the store cannot be written");
      }
    },
    cutOff: async ({ running }) => {
      did.push(`cutOff ${running.toSorted().join(",")}`);
      return due;
    },
    reported: async ({ deliveryId, outcome }) => {
      did.push(`reported ${deliveryId} ${outcome}`);
      return deliveryId !== "wrk_9";
    },
    due: async () => due,
    lastWorked: async () => null,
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
    notice: (sessionId, code) => notices.push(`${sessionId} ${code}`),
    newItemId: () => "pli_1",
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
    notices,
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

  it("holds the owner's stop at once, and does not stop again at the turn's late end", async () => {
    const { made, end, did } = link();
    made.sent("juno", undefined, true);
    await made.stop("juno");
    expect(did).toEqual(["owner juno free", "stopped"]);
    // The owner writes the correction before the stopped turn's end arrives.
    made.sent("juno", undefined, true);
    await end("juno", [{ kind: "stopped" }], [finished]);
    await made.settled();
    expect(did).toEqual(["owner juno free", "stopped", "owner juno free"]);
    expect(made.runs("juno")).toBe(true);
    await end("juno", [{ kind: "normal" }], [said("corrected"), finished]);
    expect(did.at(-1)).toBe("ended juno normal corrected done");
  });

  it("takes a stopped end nobody told of for a stop, as from an older app", async () => {
    const { end, did } = link();
    await end("juno", [{ kind: "stopped" }], [finished]);
    expect(did).toEqual(["ended juno stopped - done"]);
  });

  it("does not take what a session writes after its turn for a new turn", async () => {
    const { made, end } = link();
    made.sent("juno", undefined, true);
    expect(made.runs("juno")).toBe(true);
    await end("juno", [{ kind: "normal" }], [finished]);
    await end("juno", [], [said("a background command ended")]);
    expect(made.runs("juno")).toBe(false);
    await end("juno", [], [{ kind: "status", event: "question_asked" }]);
    expect(made.runs("juno")).toBe(false);
    await end("juno", [], [begins]);
    expect(made.runs("juno")).toBe(true);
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

describe("what cannot be saved (ADR-0700)", () => {
  it("saves a stop on the second try", async () => {
    const { made, did, notices } = link({ failing: 1 });
    expect(await made.stop("juno")).toBe(true);
    expect(did).toEqual(["stopped", "stopped"]);
    expect(notices).toEqual([]);
  });

  it("holds a stop it could not save, says so, and tries no more by itself", async () => {
    const juno = { ...turn(1), agentId: "agt_juno" };
    const { made, did, notices, end } = link({
      failing: 9,
      due: [juno, { ...turn(2), agentId: "agt_orin" }],
    });
    expect(await made.stop("juno")).toBe(false);
    expect(did).toEqual(["stopped", "stopped"]);
    expect(notices).toEqual(["juno work_stop_unsaved"]);
    // Nothing starts for the agent meanwhile; another agent goes on.
    const turns = await end("orin", [{ kind: "normal" }], [finished]);
    expect(turns.map(({ agentId }) => agentId)).toEqual(["agt_orin"]);
    expect(did.filter((each) => each === "stopped")).toHaveLength(2);
  });

  it("ends an unsaved stop when the owner writes, and tells when that message is not saved", async () => {
    const { made, end, notices } = link({ failing: 2, due: [turn(1)] });
    await made.stop("juno");
    made.sent("juno", undefined, true);
    await made.settled();
    const turns = await end("orin", [{ kind: "normal" }], [finished]);
    expect(turns).toHaveLength(1);
    expect(notices).toEqual(["juno work_stop_unsaved"]);
  });

  it("tells the owner that a message has no record, and tries once more", async () => {
    const { made, did, notices } = link({ ownerFails: 2 });
    made.sent("juno", undefined, true);
    await made.settled();
    expect(did).toEqual(["owner juno free", "owner juno free"]);
    expect(notices).toEqual(["juno work_message_unrecorded"]);
    expect(made.runs("juno")).toBe(true);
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

  it("counts the turns it knows to run, besides those the app names", async () => {
    const { made, did } = link();
    made.sent("orin", CALL, false);
    made.watch(() => undefined, { ...NONE, running: ["juno"] });
    await made.settled();
    expect(did.at(-1)).toBe("cutOff juno,orin");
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

describe("messages that were not given to an agent (ADR-0700)", () => {
  const A = `msg_${"a".repeat(24)}`;
  const B = `msg_${"b".repeat(24)}`;
  const returned = (deliveryId: string, sessionId: string | null = "juno") =>
    ({ deliveryId, outcome: "returned", sessionId, code: "owner_stopped" }) as const;

  /** The owner writes A, stops before it reaches the agent, and may write B. */
  async function stopped(writesB: boolean) {
    const made = link();
    const watch = made.made.watch(() => undefined, NONE);
    made.made.sent("juno", undefined, true, "a", A);
    await made.made.stop("juno");
    if (writesB) made.made.sent("juno", undefined, true, "b", B);
    return { ...made, watch };
  }

  it("leave no turn running when the owner writes nothing more", async () => {
    const { made, watch, did } = await stopped(false);
    expect(made.runs("juno")).toBe(true);
    expect(await watch.reported(returned(A))).toBe(true);
    expect(made.runs("juno")).toBe(false);
    expect(did.at(-1)).toBe(`returned pli_${"a".repeat(24)}`);
  });

  it("do not take the end of the next message's turn for theirs", async () => {
    const { made, watch, did, end } = await stopped(true);
    await watch.reported(returned(A));
    expect(made.runs("juno")).toBe(true);
    await end("juno", [{ kind: "normal" }], [said("b is done"), finished]);
    expect(did.at(-1)).toBe("ended juno normal b is done done");
    expect(made.runs("juno")).toBe(false);
  });

  it("give the next message's end back when they are told of after it", async () => {
    const { made, watch, did, end } = await stopped(true);
    await end("juno", [{ kind: "normal" }], [said("b is done"), finished]);
    await watch.reported(returned(A));
    await made.settled();
    expect(did.filter((each) => each.startsWith("ended"))).toEqual([
      "ended juno normal b is done done",
    ]);
    expect(made.runs("juno")).toBe(false);
  });

  it("end no stop, however late they are told of", async () => {
    const { made, watch, did, end } = await stopped(true);
    await made.stop("juno");
    await watch.reported(returned(A));
    await watch.reported(returned(A));
    await end("juno", [{ kind: "stopped" }], [finished]);
    await made.settled();
    expect(did.filter((each) => each === "stopped")).toHaveLength(2);
    expect(did.some((each) => each.startsWith("ended"))).toBe(false);
    expect(made.runs("juno")).toBe(false);
  });

  it("leave a turn they were to join", async () => {
    const { made, did, end } = link();
    const watch = made.watch(() => undefined, NONE);
    made.sent("juno", CALL, false);
    made.sent("juno", undefined, true, "a", A);
    await watch.reported({ ...returned(A), code: "session_ended" });
    expect(made.runs("juno")).toBe(true);
    await end("juno", [{ kind: "normal" }], [said("the call is done"), finished]);
    expect(did.at(-1)).toBe("ended juno normal the call is done done");
  });

  it("are the same for a call: its agent is free again, and the report reaches the room", async () => {
    const { made, did } = link();
    const watch = made.watch(() => undefined, NONE);
    made.sent("juno", CALL, false);
    await watch.reported({ ...returned(CALL, null), code: "session_ended" });
    expect(made.runs("juno")).toBe(false);
    expect(did.at(-1)).toBe(`reported ${CALL} returned`);
  });

  it("are the owner's only with their number, once the app numbers them", async () => {
    const { made, did } = link();
    made.sent("juno", undefined, true, "a", A);
    made.sent("juno", undefined, true, "Lervo's own text in an unknown form");
    await made.settled();
    expect(did).toEqual(["owner juno free"]);
  });
});

describe("a repository whose records are not active (ADR-0700)", () => {
  it("is told once in a conversation", async () => {
    const inactive = Object.assign(new Error("inactive"), { code: "work_inactive" });
    const { made, notices } = link({ ownerError: inactive });
    for (let n = 0; n < 3; n += 1) made.sent("juno", undefined, true);
    made.sent("orin", undefined, true);
    await made.settled();
    expect(notices).toEqual(["juno work_inactive", "orin work_inactive"]);
  });
});
