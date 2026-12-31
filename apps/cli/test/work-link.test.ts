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
    /** How often an end cannot be saved. */
    endFails?: number;
    /** What an end that cannot be saved throws; a plain error without a code when left out. */
    endError?: Error;
    /** How often the conversation cannot be read. */
    contextFails?: number;
    /** The messages a core before this one left cannot be read. */
    leftFails?: boolean;
    /** How many steps of call reports the room cannot take at all. */
    reportFails?: number;
    /** Settles when the first end may be saved. */
    firstSaved?: Promise<void>;
    /** Settles when a stop may be saved. */
    stopSaved?: Promise<void>;
    /**
     * What may go out, as the room judges it from which sessions this link counts as running and
     * which wait for an end to be judged.
     */
    dueOf?: (
      runs: (sessionId: string) => boolean,
      judging: (sessionId: string) => boolean,
    ) => RoomDelivery[];
    /**
     * Settles when a look may read what is due. Given, each look is told in `did` as `due`; the
     * other tests leave it out, so what they compare holds no look.
     */
    looking?: () => Promise<void>;
    /** How many parts each look has; each is told in `did` as a look is. One when left out. */
    parts?: number;
    /** Settles when a step of call reports may reach the room. */
    reporting?: () => Promise<void>;
  } = {},
) {
  const did: string[] = [];
  /** What each look was asked for, in order. */
  const causes: string[] = [];
  /** How many reports each step passed to the room. */
  const reportSteps: number[] = [];
  let failing = options.failing ?? 0;
  let ownerFails = options.ownerFails ?? 0;
  let endFails = options.endFails ?? 0;
  let contextFails = options.contextFails ?? 0;
  let reportFails = options.reportFails ?? 0;
  let firstSaved = options.firstSaved;
  const notices: string[] = [];
  /** What each notice showed, in the order of `notices`. */
  const noticesShown: unknown[] = [];
  const failures: string[] = [];
  const turnMessages: (readonly string[])[] = [];
  const turnAnswers: (readonly string[])[] = [];
  /** When each ended turn began, as its end carried it. */
  const turnStarts: (number | null)[] = [];
  let due = options.due ?? [];
  // As the room does, it asks the link whether an agent's stop waits to be saved (Bora, #1740).
  // As the room does, it gives nothing out once this process no longer hands calls out (pli_3c8d04bb).
  const free = (turns: RoomDelivery[]) =>
    made.handsOut() ? turns.filter((turn) => !made.stopUnsaved(turn, turn.sessionId ?? null)) : [];
  const dueNow = () =>
    free(
      options.dueOf?.(
        (sessionId) => made.runs(sessionId),
        (sessionId) => made.judging(sessionId),
      ) ?? due,
    );
  const looked = async () => {
    if (!made.handsOut()) return [];
    if (options.looking !== undefined) {
      did.push("due");
      await options.looking();
    }
    return dueNow();
  };
  const room: WorkLinkRoom = {
    messageNotGiven: async () => undefined,
    senderOf: () => null,
    sentBy: async (texts) => texts.map(() => null),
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
    ended: async (_c, sessionId, { end, text, said: messages, shown, background, startedMs }) => {
      turnStarts.push(startedMs);
      turnMessages.push(messages);
      turnAnswers.push(shown);
      const saving = firstSaved;
      firstSaved = undefined;
      await saving;
      if (endFails > 0) {
        endFails -= 1;
        throw options.endError ?? new Error("the store cannot be written");
      }
      did.push(
        `ended ${sessionId} ${end.kind} ${text ?? "-"} ${background ? "background" : "done"}`,
      );
    },
    backgroundEnded: async (_c, sessionId) => void did.push(`background ${sessionId}`),
    stopped: async (_c) => {
      await options.stopSaved;
      did.push("stopped");
      if (failing > 0) {
        failing -= 1;
        throw new Error("the store cannot be written");
      }
    },
    cutOff: async ({ running }) => {
      did.push(`cutOff ${running.toSorted().join(",")}`);
    },
    reported: async (reports) => {
      await options.reporting?.();
      reportSteps.push(reports.length);
      if (reportFails > 0) {
        reportFails -= 1;
        throw new Error("the registered projects cannot be read");
      }
      return reports.map(({ deliveryId, outcome }) => {
        did.push(`reported ${deliveryId} ${outcome}`);
        return { status: "fulfilled", value: deliveryId !== "wrk_9" } as const;
      });
    },
    due: looked,
    look: (cause) => {
      causes.push(cause);
      let left = options.parts ?? 1;
      return {
        next: async () => {
          const calls = await looked();
          left -= 1;
          return { calls, over: left > 0 ? null : { nextAt: options.resetAt ?? null } };
        },
      };
    },
    lastWorked: async () => null,
  };
  const readContext = async (sessionId: string) => {
    if (contextFails > 0) {
      contextFails -= 1;
      throw new Error("the launch records cannot be read");
    }
    return context(sessionId);
  };
  const unread = Promise.reject(new Error("the records cannot be read"));
  unread.catch(() => undefined);
  const timers: { at: number; run: () => void }[] = [];
  let now = Date.parse("2026-12-02T10:00:00.000Z");
  const made = new WorkLink(room, readContext, {
    now: () => now,
    schedule: (run, delayMs) => {
      const timer = { at: delayMs, run };
      timers.push(timer);
      return () => timers.splice(timers.indexOf(timer), 1);
    },
    notice: (sessionId, code, shown) => {
      notices.push(`${sessionId} ${code}`);
      noticesShown.push(shown);
    },
    failed: (code, tries, error) =>
      failures.push(`${code} ${tries} ${error instanceof Error ? error.message : "?"}`),
    newItemId: () => "pli_1",
    ...(options.leftFails === true ? { arrivals: { left: unread } as never } : {}),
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
    answers: readonly string[] = [],
    uptakes: readonly number[] | null = [],
  ) => made.output(sessionId, events, ends, tasks, answers, uptakes);
  return {
    made,
    did,
    causes,
    reportSteps,
    notices,
    noticesShown,
    failures,
    turnMessages,
    turnAnswers,
    turnStarts,
    timers,
    end,
    change: () => records(),
    setDue: (next: RoomDelivery[]) => (due = next),
    setNow: (at: string) => (now = Date.parse(at)),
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

  it("passes on when a turn began, or that this process did not see it begin (pli_8fc41267)", async () => {
    const { made, end, turnStarts, setNow } = link();
    const began = Date.parse("2026-12-02T10:00:00.000Z");
    made.sent("juno", CALL, false);
    setNow("2026-12-02T10:01:00.000Z");
    made.sent("juno", undefined, true);
    await end("juno", [{ kind: "normal" }], [finished]);
    made.sent("noel", CALL, false);
    made.exited("noel");
    made.watch(() => undefined, { running: ["haru", "mira"], unknown: [] });
    await end("haru", [{ kind: "normal" }], [finished]);
    made.exited("mira");
    await made.settled();
    expect(turnStarts).toEqual([began, began + 60_000, null, null]);
  });

  // Bora on #1167: once a turn end's answer goes at its bound, the session's next output may come
  // while the end is saved. Two ends in one output then took the next turn's words and its turn.
  it("takes every end of an output before the next output, however long saving takes", async () => {
    let save = () => {};
    const { end, did, made } = link({ firstSaved: new Promise<void>((settle) => (save = settle)) });
    const first = end("s", [{ kind: "normal" }, { kind: "normal" }], [said("B"), finished]);
    const next = end("s", [], [begins, said("C")]);
    save();
    await Promise.all([first, next]);
    expect(did).toEqual(["ended s normal B done", "ended s normal - done"]);
    expect(made.runs("s")).toBe(true);
  });

  // pli_17bfc1cb: a late end's log line names what its turn was of and what it waited behind.
  it("says where a session's next output stands: what its turn is of, and the steps before it", async () => {
    let save: () => void = () => undefined;
    const { end, made } = link({ firstSaved: new Promise<void>((settle) => (save = settle)) });
    expect(made.placeOf("juno")).toEqual({ given: [], ahead: 0, aheadBy: {} });
    const message = `msg_${"c".repeat(24)}`;
    made.sent("juno", undefined, true, "hello", message);
    made.sent("juno", CALL, false);
    await made.settled();
    expect(made.placeOf("juno")).toEqual({ given: [message, CALL], ahead: 0, aheadBy: {} });
    const ending = end("juno", [{ kind: "normal" }], [finished]);
    // The end and its saving wait; another session's output stands behind both, each named.
    expect(made.placeOf("haru")).toEqual({
      given: [],
      ahead: 2,
      aheadBy: { turn_end: 1, end: 1 },
    });
    expect(made.placeOf("juno").given).toEqual([]);
    save();
    await ending;
    await made.settled();
    expect(made.placeOf("haru")).toEqual({ given: [], ahead: 0, aheadBy: {} });
  });

  // Each kind is counted as it is queued, so a step named for another kind fails here, as `look`
  // and `report` swapped once passed every other test (Bora, #1861).
  it("names each step queued behind a waiting look by what it is for (pli_c9284e4b)", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const { made, did, change, end } = link({ looking: () => freed });
    made.watch(() => undefined, NONE);
    // Orin's turn runs, so its stop holds its end back from being judged.
    await end("orin", [], [begins]);
    await made.settled();
    did.length = 0;
    hold();
    change();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    const expected: Partial<Record<string, number>> = { look: 1 };
    const queues = (action: () => unknown, ...steps: string[]) => {
      void (async () => action())().catch(() => undefined);
      for (const step of steps) expected[step] = (expected[step] ?? 0) + 1;
      const ahead = Object.values(expected).reduce((sum, count) => sum! + count!, 0);
      expect(made.placeOf("haru")).toEqual({ given: [], ahead, aheadBy: expected });
    };
    expect(made.placeOf("haru")).toEqual({ given: [], ahead: 1, aheadBy: { look: 1 } });
    queues(() => made.sent("juno", undefined, true, "hello", `msg_${"c".repeat(24)}`), "message");
    queues(() => made.sent("juno", CALL, false), "call");
    queues(() => end("juno", [{ kind: "normal" }], [finished]), "turn_end", "end");
    // A stopped turn's end is not judged: what waited for its last words is looked up instead.
    queues(() => made.stop("orin"), "stop");
    queues(() => end("orin", [{ kind: "normal" }], []), "turn_end", "due");
    queues(
      () => made.reported({ deliveryId: "wrk_9", outcome: "written", sessionId: "s", code: null }),
      "report",
    );
    queues(() => made.exited("mira"), "exit");
    queues(() => made.watch(() => undefined, NONE), "watch");
    queues(() => made.settled(), "settle");
    free();
    await made.settled();
    expect(made.placeOf("haru")).toEqual({ given: [], ahead: 0, aheadBy: {} });
  });

  it("names for a stopped turn's late end only what came before the stop, as the end takes it (Bora, #1787)", async () => {
    const { made, end } = link();
    const later = `wrk_${"d".repeat(24)}_1`;
    made.sent("juno", CALL, false);
    await made.stop("juno");
    // Given after the stop: the turn that takes it is the next one, not the stopped one.
    made.sent("juno", later, false);
    await made.settled();
    expect(made.placeOf("juno").given).toEqual([CALL]);
    await end("juno", [{ kind: "stopped" }], [finished]);
    await made.settled();
    expect(made.placeOf("juno").given).toEqual([later]);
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

  // pli_da69b098: a call waited days for whatever turn the agent that changed its record ran next.
  it("says whether a running turn may have run at a time: one that began by then", async () => {
    const { made, end, setNow } = link();
    made.sent("juno", CALL, false);
    setNow("2026-12-02T10:05:00.000Z");
    made.sent("juno", undefined, true);
    expect(made.runs("juno")).toBe(true);
    expect(made.runs("juno", "2026-12-02T10:00:00.000Z")).toBe(true);
    expect(made.runs("juno", "2026-12-02T10:01:00.000Z")).toBe(true);
    expect(made.runs("juno", "2026-12-02T09:59:59.999Z")).toBe(false);
    await end("orin", [], [begins]);
    expect(made.runs("orin", "2026-12-02T10:04:00.000Z")).toBe(false);
    expect(made.runs("orin", "2026-12-02T10:05:00.000Z")).toBe(true);
    await end("orin", [{ kind: "normal" }], [finished]);
    expect(made.runs("orin", "2026-12-02T10:05:00.000Z")).toBe(false);
  });

  it("dates a turn by when a message was first given, though the same number is given again", () => {
    const { made, setNow } = link();
    made.sent("juno", CALL, false);
    setNow("2026-12-02T10:05:00.000Z");
    made.sent("juno", CALL, false);
    // A change at 10:01 may be the turn's own, which began with the call at 10:00.
    expect(made.runs("juno", "2026-12-02T10:01:00.000Z")).toBe(true);
  });

  it("still knows when a turn the owner stopped began", async () => {
    const { made, setNow } = link();
    setNow("2026-12-02T10:00:00.000Z");
    made.sent("juno", CALL, false);
    await made.stop("juno");
    // Its end is still to come, so it runs; a change written before it began is not its own.
    expect(made.runs("juno")).toBe(true);
    expect(made.runs("juno", "2026-12-02T09:59:00.000Z")).toBe(false);
    expect(made.runs("juno", "2026-12-02T10:01:00.000Z")).toBe(true);
    await made.settled();
  });

  it("takes a turn whose process ended for a cut off one, and a session without a turn for nothing", async () => {
    const { made, did } = link();
    made.sent("juno", CALL, false);
    made.exited("juno");
    made.exited("orin");
    await made.settled();
    expect(did).toEqual([`began juno ${CALL}`, "ended juno cut_off - done"]);
  });

  it("counts no turn as running once its process ended without the turn's end (pli_14bd4574)", async () => {
    const { made } = link();
    // A call's turn, a turn the provider began by itself, and one the app said runs.
    made.sent("juno", CALL, false);
    await made.output("orin", [begins], [], null);
    made.watch(() => undefined, { running: ["noel"], unknown: [] });
    await made.settled();
    for (const sessionId of ["juno", "orin", "noel"]) {
      expect(made.runs(sessionId)).toBe(true);
      made.exited(sessionId);
      expect(made.runs(sessionId)).toBe(false);
      expect(made.runs(sessionId, "2026-12-02T10:01:00.000Z")).toBe(false);
    }
    await made.settled();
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

describe("what cannot be read or saved (ADR-0700)", () => {
  it("tries an end once more, and then says that it was not saved", async () => {
    const once = link({ endFails: 1 });
    await once.end("juno", [{ kind: "normal" }], [said("x"), finished]);
    expect(once.did).toEqual(["ended juno normal x done"]);
    expect(once.notices).toEqual([]);
    const twice = link({ endFails: 2 });
    expect(await twice.end("juno", [{ kind: "normal" }], [said("x"), finished])).toEqual([]);
    expect(twice.notices).toEqual(["juno work_turn_unrecorded"]);
    expect(twice.made.runs("juno")).toBe(false);
  });

  it("shows the code of why an end could not be saved, and none when the error has none (pli_c7cb2628)", async () => {
    const cause = Object.assign(new Error("the format file is damaged"), {
      code: "event_writer_coordinate_invalid",
    });
    const coded = link({ endFails: 2, endError: new Error("save failed", { cause }) });
    await coded.end("juno", [{ kind: "normal" }], [said("x"), finished]);
    expect(coded.notices).toEqual(["juno work_turn_unrecorded"]);
    expect(coded.noticesShown).toEqual([{ code: "event_writer_coordinate_invalid" }]);
    const uncoded = link({ endFails: 2 });
    await uncoded.end("juno", [{ kind: "normal" }], [said("x"), finished]);
    expect(uncoded.noticesShown).toEqual([undefined]);
  });

  it("logs why an end could not be saved, each try (pli_6e2c6336)", async () => {
    const once = link({ endFails: 1 });
    await once.end("juno", [{ kind: "normal" }], [said("x"), finished]);
    expect(once.failures).toEqual(["work_turn_unrecorded 1 the store cannot be written"]);
    const twice = link({ endFails: 2 });
    await twice.end("juno", [{ kind: "normal" }], [said("x"), finished]);
    expect(twice.failures).toEqual([
      "work_turn_unrecorded 1 the store cannot be written",
      "work_turn_unrecorded 2 the store cannot be written",
    ]);
    expect(twice.notices).toEqual(["juno work_turn_unrecorded"]);
  });

  it("passes every message of the turn that may name an agent, and starts the next turn with none (pli_6e2c6336)", async () => {
    const { end, did, turnMessages } = link();
    await end("juno", [], [said("@Orin, please review #1279."), said("No name here.")]);
    await end("juno", [{ kind: "normal" }], [said("Rewritten, as the rule asks."), finished]);
    expect(did).toEqual(["ended juno normal Rewritten, as the rule asks. done"]);
    expect(turnMessages).toEqual([["@Orin, please review #1279."]]);
    await end("juno", [{ kind: "normal" }], [said("@Noel, yours."), finished]);
    expect(turnMessages.at(-1)).toEqual(["@Noel, yours."]);
  });

  it("keeps a held answer without `@` for the turn's calls, in order, and none in the next turn (pli_f04ac257)", async () => {
    // Juno asked Noel without `@`; the provider said the answer ended there. A Stop hook held the
    // turn, Juno assigned the work, and ended with one short line.
    const { end, did, turnMessages, turnAnswers } = link();
    const asked = "Noel, please review #1353: the held message reaches the call.";
    await end("juno", [], [said("Reading the diff first."), said(asked)], null, [asked]);
    await end("juno", [{ kind: "normal" }], [said("Recorded."), finished], null, ["Recorded."]);
    expect(did).toEqual(["ended juno normal Recorded. done"]);
    expect(turnMessages).toEqual([[asked, "Recorded."]]);
    expect(turnAnswers).toEqual([[asked, "Recorded."]]);
    await end("juno", [{ kind: "normal" }], [said("Next."), finished]);
    expect(turnMessages.at(-1)).toEqual([]);
    expect(turnAnswers.at(-1)).toEqual([]);
  });

  it("reads a conversation once more before it gives anything up", async () => {
    const { made, did, notices } = link({ contextFails: 1 });
    expect(await made.stop("juno")).toBe(true);
    expect(did).toEqual(["stopped"]);
    expect(notices).toEqual([]);
  });

  it("holds a stop in a conversation it cannot read, and tells that it is not saved", async () => {
    const juno = { ...turn(1), agentId: "agt_juno", sessionId: "juno" };
    const { made, end, did, notices } = link({
      contextFails: 2,
      due: [juno, { ...turn(2), agentId: "agt_orin" }],
    });
    expect(await made.stop("juno")).toBe(false);
    expect(did).toEqual([]);
    expect(notices).toEqual(["juno work_stop_unsaved"]);
    const turns = await end("orin", [{ kind: "normal" }], [finished]);
    expect(turns.map(({ agentId }) => agentId)).toEqual(["agt_orin"]);
    // The owner's word ends it, as any other stop.
    made.sent("juno", undefined, true);
    await made.settled();
    expect(await end("orin", [{ kind: "normal" }], [finished])).toHaveLength(2);
  });

  it("holds that stop also when a message from before it is still being recorded", async () => {
    const juno = { ...turn(1), agentId: "agt_juno", sessionId: "juno" };
    const { made, end } = link({ contextFails: 4, due: [juno] });
    made.sent("juno", undefined, true);
    expect(await made.stop("juno")).toBe(false);
    expect(await end("orin", [{ kind: "normal" }], [finished])).toEqual([]);
  });

  it("tells of a message, a call, and an end in a conversation it cannot read", async () => {
    const message = link({ contextFails: 2 });
    message.made.sent("juno", undefined, true);
    await message.made.settled();
    expect(message.notices).toEqual(["juno work_message_unrecorded"]);
    const call = link({ contextFails: 2 });
    call.made.sent("juno", CALL, false);
    await call.made.settled();
    expect(call.notices).toEqual(["juno work_call_unrecorded"]);
    const ended = link({ contextFails: 2 });
    await ended.end("juno", [{ kind: "normal" }], [finished]);
    expect(ended.notices).toEqual(["juno work_turn_unrecorded"]);
  });
});

describe("an agent that is stopped (ADR-0700)", () => {
  it("gives a call before a stop pressed after it was decided, and holds it for one pressed before (Bora, #1740)", async () => {
    // The room decides what a look gives out and logs it as given. The calls once went out only
    // after that step, so a stop pressed meanwhile held the agent before its calls left, which
    // then went to the stopped session all the same.
    const juno = { ...turn(1), sessionId: "juno" };
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const { made, change, did, setDue } = link({ looking: () => freed });
    const sent: { turns: RoomDelivery[]; held: boolean }[] = [];
    made.watch(
      (turns) => sent.push({ turns: [...turns], held: made.stopUnsaved(juno, "juno") }),
      NONE,
    );
    await made.settled();
    setDue([juno]);
    did.length = 0;
    hold();
    change();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    // This look decides after the stop is pressed and before the stop's own step.
    const stopped = made.stop("juno");
    free();
    expect(await stopped).toBe(true);
    expect(sent).toEqual([{ turns: [juno], held: false }]);
    expect(did).toEqual(["due", "stopped"]);
  });

  it("holds a turn end's calls for a stop pressed before the look that end asked for (ADR-0873)", async () => {
    let save = () => {};
    const juno = { ...turn(1), sessionId: "juno" };
    const { made, end, did, setDue } = link({
      stopSaved: new Promise<void>((settle) => (save = settle)),
    });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), NONE);
    await made.settled();
    setDue([juno]);
    const ended = end("juno", [{ kind: "normal" }], [finished]);
    const stopped = made.stop("juno");
    expect(await ended).toEqual([]);
    save();
    expect(await stopped).toBe(true);
    // The stop was saved before the look began, and the records it wrote are what the look reads.
    expect(did.slice(-2)).toEqual(["ended juno normal - done", "stopped"]);
    expect(sent).toEqual([]);
  });

  it("lets what it already gave a teammate start when its turn has ended", async () => {
    const { made, end, setDue } = link();
    made.sent("juno", undefined, true);
    await made.stop("juno");
    // Until then its last words are still to come, so the teammate's turn waits for them.
    setDue([{ ...turn(1), agentId: "agt_orin" }]);
    const turns = await end("juno", [{ kind: "stopped" }], [finished]);
    expect(turns.map(({ agentId }) => agentId)).toEqual(["agt_orin"]);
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

  // pli_f3a66916: every change of the records queued one more look, and each look reads every
  // repository; once looks took longer than changes came, a turn's end waited up to 150 minutes.
  it("queues one look for every change said while a look waits, and no more", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const { made, did, change, end } = link({ due: [turn(1)], looking: () => freed });
    made.watch(() => undefined, NONE);
    await made.settled();
    did.length = 0;
    hold();
    change();
    // The first look has begun and waits; what changes now waits for it.
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    for (let n = 0; n < 50; n += 1) change();
    free();
    await made.settled();
    expect(did).toEqual(["due", "due"]);
    // A look that has not begun moves behind a turn's end queued after it, and reads what it changed.
    did.length = 0;
    hold();
    change();
    change();
    const ended = end("juno", [{ kind: "normal" }], [said("done"), finished]);
    change();
    change();
    free();
    await ended;
    await made.settled();
    expect(did).toEqual(["ended juno normal done done", "due"]);
  });

  // pli_420f7c4c: a look for the records alone reads only the repositories where they moved.
  it("says whether the records asked for a look or anything else did (ADR-0980)", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const { made, causes, change, end, timers } = link({
      looking: () => freed,
      resetAt: "2026-12-02T13:00:00.000Z",
    });
    made.watch(() => undefined, NONE);
    await made.settled();
    expect(causes).toEqual(["sessions"]);
    change();
    await made.settled();
    timers.at(-1)!.run();
    await made.settled();
    await end("juno", [{ kind: "normal" }], [said("done"), finished]);
    await made.settled();
    expect(causes).toEqual(["sessions", "records", "records", "sessions"]);
    // A change behind a turn's end joins its look, which stays the look for the end too.
    causes.length = 0;
    freed = new Promise<void>((settle) => (free = settle));
    change();
    while (causes.length === 0) await new Promise((settle) => setImmediate(settle));
    const ended = end("juno", [{ kind: "normal" }], [said("again"), finished]);
    change();
    free();
    await ended;
    change();
    await made.settled();
    expect(causes.slice(0, 2)).toEqual(["records", "sessions"]);
    change();
    await made.settled();
    expect(causes.at(-1)).toBe("records");
  });

  it("keeps a look asked for by a turn's end when the records change before it begins (ADR-0980)", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const { made, did, causes, change, end } = link({ parts: 2, looking: () => freed });
    made.watch(() => undefined, NONE);
    await made.settled();
    causes.length = 0;
    freed = new Promise<void>((settle) => (free = settle));
    change();
    const first = did.length;
    while (did.length === first) await new Promise((settle) => setImmediate(settle));
    // The end runs between the two parts of that look; the second part then holds the next look.
    const ended = end("juno", [{ kind: "normal" }], [said("done"), finished]);
    const between = free;
    freed = new Promise<void>((settle) => (free = settle));
    between();
    await ended;
    change();
    free();
    await made.settled();
    expect(causes).toEqual(["records", "sessions"]);
  });

  // pli_d9f2fa68: on 0.103.0, 18 of 25 turn ends late in 4.2 hours had steps ahead, 19 of those 33
  // steps looks; each step said while a look waited queued one more look after it.
  it("holds a turn's end behind the look that has begun only, however many steps came while it ran", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const { made, did, change, end } = link({ looking: () => freed });
    const watch = made.watch(() => undefined, NONE);
    await made.settled();
    did.length = 0;
    hold();
    change();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    // While the look runs, a change follows each of 20 reports, as on the core log.
    const kept = Array.from({ length: 20 }, (_, n) => {
      const report = watch.reported({
        deliveryId: `wrk_${100 + n}`,
        outcome: "written",
        sessionId: "s",
        code: null,
      });
      change();
      return report;
    });
    const ended = end("juno", [{ kind: "normal" }], [said("done"), finished]);
    change();
    // The next look takes its place once this one is over, so one part of one look stands ahead.
    expect(made.placeOf("haru").aheadBy.look).toBe(1);
    free();
    await Promise.all(kept);
    await ended;
    await made.settled();
    const looks = (lines: readonly string[]) => lines.filter((line) => line === "due").length;
    const judged = did.indexOf("ended juno normal done done");
    expect(looks(did.slice(0, judged))).toBe(1);
    expect(looks(did.slice(judged))).toBe(1);
  });

  // ADR-0873: a look of every repository ran in one step, up to 26s, and an end waited for all of it.
  it("holds a turn's end behind one part of a look, and runs one look at a time", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const { made, did, change, end } = link({ parts: 3, looking: () => freed });
    made.watch(() => undefined, NONE);
    await made.settled();
    did.length = 0;
    hold();
    change();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    change();
    const ended = end("juno", [{ kind: "normal" }], [said("done"), finished]);
    expect(made.placeOf("haru").aheadBy).toEqual({ look: 1, turn_end: 1, end: 1 });
    free();
    expect(await ended).toEqual([]);
    expect(did.slice(0, 2)).toEqual(["due", "ended juno normal done done"]);
    await made.settled();
    // The two parts left, then the one look the change and the end asked for, of three parts.
    expect(did.slice(2)).toEqual(Array.from({ length: 5 }, () => "due"));
  });

  // Orin, #1954: a look that moved again whenever a step came behind it began only once none came.
  // In a probe with a report every 1 ms, it began 3,004 and 5,903 ms after its change.
  it("moves a look that has not begun once only, so steps that keep coming do not hold it back", async () => {
    const held: (() => void)[] = [];
    const { made, did, change } = link({
      looking: async () => undefined,
      reporting: () => new Promise<void>((settle) => held.push(settle)),
    });
    const watch = made.watch(() => undefined, NONE);
    await made.settled();
    did.length = 0;
    const written = (n: number) =>
      ({ deliveryId: `wrk_${n}`, outcome: "written", sessionId: "s", code: null }) as const;
    const begun = async () => {
      while (held.length === 0) await new Promise((settle) => setImmediate(settle));
    };
    const kept = [watch.reported(written(100))];
    await begun();
    change();
    // A report follows each step as it begins, 10 in all, so a step is always queued behind the look.
    for (let n = 101; n <= 110; n += 1) {
      kept.push(watch.reported(written(n)));
      held.shift()!();
      await begun();
    }
    let all = false;
    const settledAll = Promise.all(kept).then(() => (all = true));
    while (!all) {
      while (held.length > 0) held.shift()!();
      await new Promise((settle) => setImmediate(settle));
    }
    await settledAll;
    await made.settled();
    const reported = did.slice(0, did.indexOf("due")).filter((line) => line.startsWith("reported"));
    expect(reported).toEqual(["reported wrk_100 written", "reported wrk_101 written"]);
  });

  // Orin, #1954: a look waiting when `settled()` is asked moves behind the step it queues.
  it("settles only once a look that moved behind it has run", async () => {
    let looking = Promise.resolve();
    const held: (() => void)[] = [];
    const { made, did, change } = link({
      looking: () => looking,
      reporting: () => new Promise<void>((settle) => held.push(settle)),
    });
    const watch = made.watch(() => undefined, NONE);
    await made.settled();
    did.length = 0;
    let free = () => {};
    looking = new Promise<void>((settle) => (free = settle));
    const kept = watch.reported({
      deliveryId: "wrk_100",
      outcome: "written",
      sessionId: "s",
      code: null,
    });
    while (held.length === 0) await new Promise((settle) => setImmediate(settle));
    change();
    let settled = false;
    const settling = made.settled().then(() => (settled = true));
    held.shift()!();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    expect(settled).toBe(false);
    free();
    await settling;
    await kept;
    expect(did).toEqual(["reported wrk_100 written", "due"]);
  });

  // pli_c9284e4b: a new core hears every report the app kept. On 0.102.12 a turn's end waited 25s
  // behind 253 of them, one step each (generation 14, 12-19 07:54Z).
  it("passes every report said while a step waits on in one step, so a turn's end waits behind one", async () => {
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const { made, did, change, end, reportSteps } = link({ looking: () => freed });
    const watch = made.watch(() => undefined, NONE);
    await made.settled();
    did.length = 0;
    hold();
    change();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    const written = (n: number) =>
      ({ deliveryId: `wrk_${n}`, outcome: "written", sessionId: "s", code: null }) as const;
    const kept = Array.from({ length: 253 }, (_, n) => watch.reported(written(1000 + n)));
    const ended = end("juno", [{ kind: "normal" }], [said("done"), finished]);
    // A report said after the end is passed on after it, never with the reports before it.
    const after = watch.reported(written(9));
    expect(made.placeOf("haru")).toEqual({
      given: [],
      ahead: 5,
      aheadBy: { look: 1, report: 2, turn_end: 1, end: 1 },
    });
    free();
    expect(await Promise.all(kept)).toEqual(kept.map(() => true));
    await ended;
    expect(await after).toBe(false);
    expect(reportSteps).toEqual([253, 1]);
    const at = (line: string) => did.indexOf(line);
    expect(at("reported wrk_1252 written")).toBeLessThan(at("ended juno normal done done"));
    expect(at("ended juno normal done done")).toBeLessThan(at("reported wrk_9 written"));
  });

  it("gives a session nothing while its end waits behind a look, and judges that end before its next call (pli_3c0801e7)", async () => {
    // On 0.101.1 a look queued before Bora's 02:37Z end gave her the next call at 03:24:06Z; the
    // end, judged at 03:24:53Z, took the calls that new turn was told for its own.
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const toJuno = turn(1);
    const { made, did, change, end } = link({
      dueOf: (runs, judging) => (runs("juno") || judging("juno") ? [] : [toJuno]),
      looking: () => freed,
    });
    made.watch(
      (turns) => did.push(`given ${turns.map(({ deliveryId }) => deliveryId).join(",")}`),
      { ...NONE, running: ["juno"] },
    );
    await made.settled();
    did.length = 0;
    hold();
    change();
    // The look has begun and waits; Juno's end comes now and waits behind it.
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    const ended = end("juno", [{ kind: "normal" }], [said("done"), finished]);
    expect(made.runs("juno")).toBe(false);
    expect(made.judging("juno")).toBe(true);
    free();
    await ended;
    await made.settled();
    // The look gave Juno nothing; the end was judged with its own words, and the next look gave the call.
    expect(did).toEqual(["due", "ended juno normal done done", "due", "given wrk_1"]);
    expect(made.judging("juno")).toBe(false);
  });

  it("holds the next call of a session whose process exited until the cut-off end is judged (Orin, #1823)", async () => {
    // The link stops following a session when its process exits, but the next call may still go to
    // that session's ID; the cut-off end must hold it just as an end the session told of does.
    let free = () => {};
    let freed = Promise.resolve();
    const hold = () => (freed = new Promise<void>((settle) => (free = settle)));
    const toJuno = turn(1);
    const { made, did, change } = link({
      dueOf: (runs, judging) => (runs("juno") || judging("juno") ? [] : [toJuno]),
      looking: () => freed,
    });
    made.watch(
      (turns) => did.push(`given ${turns.map(({ deliveryId }) => deliveryId).join(",")}`),
      { ...NONE, running: ["juno"] },
    );
    await made.settled();
    did.length = 0;
    hold();
    change();
    while (!did.includes("due")) await new Promise((settle) => setImmediate(settle));
    made.exited("juno");
    expect(made.runs("juno")).toBe(false);
    expect(made.judging("juno")).toBe(true);
    free();
    await made.settled();
    expect(did).toEqual(["due", "ended juno cut_off - done", "due", "given wrk_1"]);
    expect(made.judging("juno")).toBe(false);
  });

  it("frees a session's call when its end cannot be judged (pli_3c0801e7)", async () => {
    // An end whose conversation cannot be read is never judged; it must not hold the session.
    const toJuno = turn(1);
    const { made, did, end } = link({
      contextFails: 2,
      dueOf: (runs, judging) => (runs("juno") || judging("juno") ? [] : [toJuno]),
    });
    made.watch(() => undefined, { ...NONE, running: ["juno"] });
    await made.settled();
    await end("juno", [{ kind: "normal" }], [said("done"), finished]);
    await made.settled();
    expect(did.some((line) => line.startsWith("ended"))).toBe(false);
    expect(made.judging("juno")).toBe(false);
  });

  it("watches the records, and settles the turns cut off before, even when the messages left cannot be read (pli_16b57b59)", async () => {
    // The core that replaced another during an upgrade read no records for minutes; the app's ask
    // fell in that time, and no call went out after it until the core started again.
    const { made, did, change, setDue } = link({ due: [turn(1)], leftFails: true });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), { running: ["juno"], unknown: [] });
    await made.settled();
    expect(did).toEqual(["cutOff juno"]);
    expect(sent).toEqual([[turn(1)]]);
    setDue([turn(2)]);
    change();
    await made.settled();
    expect(sent).toEqual([[turn(1)], [turn(2)]]);
  });

  it("knows the sessions the app says run before anything is read (pli_16b57b59)", async () => {
    // After the laptop slept, the core could not read the records as the app asked; the sessions
    // the app said run were then not known to run, so their cut-off turns were never judged.
    const { made, did } = link();
    made.watch(() => undefined, { running: ["juno"], unknown: [] });
    expect(made.runs("juno")).toBe(true);
    // Its beginning came before this process, so it may have run at any time (pli_da69b098).
    expect(made.runs("juno", "2026-11-30T00:00:00.000Z")).toBe(true);
    made.exited("juno");
    await made.settled();
    expect(did).toEqual(["cutOff juno", "ended juno cut_off - done"]);
  });

  it("frees a session whose turn ended on the core it replaced, and judges that turn no more (pli_18bc49f9)", async () => {
    // The CLI was replaced while Noel's turn ran. The new core counted Noel as running from the
    // app's list, the end reached only the core that drained, and Noel's calls waited ten minutes
    // until the idle session ended, whose exit was then judged cut off.
    const { made, did } = link({ due: [turn(1)] });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), { running: ["noel"], unknown: [] });
    await made.settled();
    expect(made.runs("noel")).toBe(true);
    await made.endedElsewhere("noel");
    expect(made.runs("noel")).toBe(false);
    expect(sent).toEqual([[turn(1)], [turn(1)]]);
    made.exited("noel");
    await made.settled();
    expect(did).toEqual(["cutOff noel"]);
  });

  it("gives an idle agent a sender's call when the sender's turn ends on the core it replaced (pli_331a52c4)", async () => {
    // Sena's turn began on the core a CLI upgrade replaced, and she called Orin, who was idle. The
    // room holds a call while the turn that made it runs, so its last words go with it. The end
    // reached only the draining core, because the session host then running predated turns.ended:
    // Orin got the call when Sena's idle session ended, ten minutes later (2026-12-08 05:41:41
    // to 05:51:56). It goes at the end the session host passes on.
    const toOrin: RoomDelivery = { ...turn(2), agentId: "agt_orin" };
    const { made } = link({ dueOf: (runs) => (runs("sena") ? [] : [toOrin]) });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), { running: ["sena"], unknown: [] });
    await made.settled();
    expect(sent).toEqual([]);
    await made.endedElsewhere("sena");
    expect(sent).toEqual([[toOrin]]);
  });

  it("keeps a session running when it was given a turn here, or never was told of (pli_18bc49f9)", async () => {
    const { made, did } = link();
    made.watch(() => undefined, { running: ["noel"], unknown: [] });
    made.sent("noel", CALL, false);
    await made.endedElsewhere("noel");
    expect(made.runs("noel")).toBe(true);
    await made.endedElsewhere("juno");
    expect(made.runs("juno")).toBe(false);
    await made.output("noel", [finished], [{ kind: "normal" }], null);
    expect(made.runs("noel")).toBe(false);
    await made.settled();
    expect(did).toEqual(["cutOff noel", `began noel ${CALL}`, "ended noel normal - done"]);
  });

  describe("told that no core read a turn's end (pli_aac69cff)", () => {
    // The output that held the end was lost, so the turn this core gave has no end it can hear of.
    // It counted as running until the session's process ended, and the next work waited for that.
    const toNoel: RoomDelivery = { ...turn(2), agentId: "agt_noel", sessionId: "noel" };

    it("judges the turn it gave once, as cut off, and gives the next work to the same session", async () => {
      const { made, did } = link({
        dueOf: (runs, judging) => (runs("noel") || judging("noel") ? [] : [toNoel]),
      });
      const sent: RoomDelivery[][] = [];
      made.sent("noel", CALL, false);
      made.watch((turns) => sent.push([...turns]), { running: ["noel"], unknown: [] });
      await made.output("noel", [said("half")], [], null);
      await made.settled();
      expect(sent).toEqual([]);
      await made.endedUnread("noel");
      await made.settled();
      expect(made.runs("noel")).toBe(false);
      expect(sent).toEqual([[toNoel]]);
      await made.endedUnread("noel");
      made.exited("noel");
      await made.settled();
      expect(did).toEqual([`began noel ${CALL}`, "cutOff noel", "ended noel cut_off half done"]);
    });

    it("does not end a cut-off turn with words the provider worded (pli_59f549ee)", async () => {
      const { made, did, turnMessages } = link();
      made.sent("noel", CALL, false);
      made.watch(() => undefined, { running: ["noel"], unknown: [] });
      const retold = "The narration is in Korean. @Juno looks at it.";
      await made.output("noel", [said("half"), said(retold)], [], null, [], [], [retold]);
      await made.endedUnread("noel");
      await made.settled();
      expect(did).toEqual([`began noel ${CALL}`, "cutOff noel", "ended noel cut_off half done"]);
      // The person was shown it, so a name in it still counts as said.
      expect(turnMessages).toEqual([[retold]]);
    });

    it("judges a turn it was only told of, since no other core did", async () => {
      const { made, did } = link();
      made.watch(() => undefined, { running: ["noel"], unknown: [] });
      await made.endedUnread("noel");
      made.exited("noel");
      await made.settled();
      expect(did).toEqual(["cutOff noel", "ended noel cut_off - done"]);
    });

    it("judges nothing when it read the end itself and only its answer was lost", async () => {
      const { made, end, did } = link();
      made.sent("noel", CALL, false);
      await end("noel", [{ kind: "normal" }], [finished]);
      await made.endedUnread("noel");
      await made.endedUnread("nobody");
      await made.settled();
      expect(did).toEqual([`began noel ${CALL}`, "ended noel normal - done"]);
    });

    it("says nothing of the turn the owner stopped, and judges what was given after the stop", async () => {
      const stopped = link();
      stopped.made.sent("noel", CALL, false);
      await stopped.made.stop("noel");
      await stopped.made.endedUnread("noel");
      await stopped.made.settled();
      expect(stopped.made.runs("noel")).toBe(false);
      expect(stopped.did).toEqual([`began noel ${CALL}`, "stopped"]);

      const written = link();
      written.made.sent("noel", CALL, false);
      await written.made.stop("noel");
      written.made.sent("noel", undefined, true);
      await written.made.endedUnread("noel");
      await written.made.settled();
      expect(written.made.runs("noel")).toBe(false);
      expect(written.did.filter((line) => line.startsWith("ended"))).toEqual([
        "ended noel cut_off - done",
      ]);
    });

    describe("and that turn's end comes after all (Nari on #2391)", () => {
      const NEXT = `wrk_${"b".repeat(24)}_1`;
      const normal: HostedTurnEnd = { kind: "normal" };
      const begins: HostedDecodedEvent = { kind: "status", event: "turn_started" };
      /** A session whose turn was judged without its end, and that was given the next work. */
      const judgedUnread = async (options: Parameters<typeof link>[0] = {}) => {
        const made = link(options);
        made.made.sent("noel", CALL, false);
        await made.made.endedUnread("noel");
        made.made.sent("noel", NEXT, false);
        await made.made.settled();
        const ends = () => made.did.filter((line) => line.startsWith("ended"));
        expect(ends()).toEqual(["ended noel cut_off - done"]);
        return { ...made, ends };
      };

      it("judges each turn once, with its own words", async () => {
        const { made, end, ends, turnMessages } = await judgedUnread();
        await end("noel", [normal], [said("@Juno the old turn's"), finished], null, [
          "@Juno the old turn's",
        ]);
        expect(made.runs("noel")).toBe(true);
        expect(ends()).toHaveLength(1);
        await end("noel", [], [begins], null, [], [0]);
        await end("noel", [normal], [said("the next one's"), finished]);
        await made.settled();
        expect(made.runs("noel")).toBe(false);
        expect(ends()).toEqual([
          "ended noel cut_off - done",
          "ended noel normal the next one's done",
        ]);
        expect(turnMessages.flat()).toEqual([]);
      });

      it("tells the two apart when one output holds the end and the next turn", async () => {
        const { made, end, ends } = await judgedUnread();
        const events = [said("old"), finished, begins, said("next"), finished];
        await end("noel", [normal, { kind: "stopped" }], events, null, ["old"], [1]);
        await made.settled();
        expect(made.runs("noel")).toBe(false);
        expect(ends()).toEqual(["ended noel cut_off - done", "ended noel stopped next done"]);
      });

      it("takes an end after the provider took up the next work for that work's", async () => {
        // The old end never comes, or the running turn read the message and one end closes both.
        for (const uptakes of [[0], null]) {
          const { made, end, ends } = await judgedUnread();
          await end("noel", [normal], [begins, said("next"), finished], null, [], uptakes);
          await made.settled();
          expect(made.runs("noel")).toBe(false);
          expect(ends()).toEqual(["ended noel cut_off - done", "ended noel normal next done"]);
        }
      });

      it("keeps a stop of the next work for that work's end", async () => {
        const { made, end, ends } = await judgedUnread();
        await made.stop("noel");
        await end("noel", [normal], [finished]);
        expect(made.runs("noel")).toBe(true);
        await end("noel", [{ kind: "stopped" }], [begins, finished], null, [], [0]);
        await made.settled();
        expect(made.runs("noel")).toBe(false);
        expect(ends()).toHaveLength(1);
      });

      it("judges nothing when nothing was given since, and gives what waited for it", async () => {
        const waits: { due: boolean } = { due: false };
        const { made, end, did } = link({
          dueOf: (runs) => (waits.due && !runs("noel") ? [toNoel] : []),
        });
        const sent: RoomDelivery[][] = [];
        made.sent("noel", CALL, false);
        made.watch((turns) => sent.push([...turns]), { running: ["noel"], unknown: [] });
        await made.endedUnread("noel");
        // The provider writes on, which looks like a turn it began by itself.
        await end("noel", [], [begins, said("still")]);
        await made.settled();
        waits.due = true;
        expect(made.runs("noel")).toBe(true);
        expect(sent).toEqual([]);
        await end("noel", [normal], [finished]);
        await made.settled();
        expect(made.runs("noel")).toBe(false);
        expect(sent).toEqual([[toNoel]]);
        expect(did.filter((line) => line.startsWith("ended"))).toEqual([
          "ended noel cut_off - done",
        ]);
      });
    });
  });

  it("counts a turn that began behind an end in the same output as running", async () => {
    const { made, end } = link();
    made.sent("noel", CALL, false);
    await end("noel", [{ kind: "normal" }], [finished, { kind: "status", event: "turn_started" }]);
    expect(made.runs("noel")).toBe(true);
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

describe("a process the app no longer asks for the turns (pli_3c8d04bb)", () => {
  it("stops looking and waiting for a reset, and still judges a turn's end", async () => {
    const { made, did, timers, change, end } = link({
      due: [turn(1)],
      resetAt: "2026-12-02T13:00:00.000Z",
      looking: async () => undefined,
    });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), NONE);
    await made.settled();
    expect(made.handsOut()).toBe(true);
    expect(timers).toHaveLength(1);
    made.unwatch();
    expect(made.handsOut()).toBe(false);
    expect(timers).toEqual([]);
    did.length = 0;
    change();
    await made.settled();
    expect(await end("juno", [{ kind: "normal" }], [said("done"), finished])).toEqual([]);
    expect(sent).toEqual([[turn(1)]]);
    expect(did).not.toContain("due");
    expect(did).toContain("ended juno normal done done");
  });

  it("gives calls out again once the app asks it for the turns again (Orin, #1842)", async () => {
    const { made, timers, change } = link({
      due: [turn(1)],
      resetAt: "2026-12-02T13:00:00.000Z",
      looking: async () => undefined,
    });
    const sent: RoomDelivery[][] = [];
    made.watch((turns) => sent.push([...turns]), NONE);
    await made.settled();
    made.unwatch();
    sent.length = 0;
    made.watch((turns) => sent.push([...turns]), NONE);
    await made.settled();
    expect(made.handsOut()).toBe(true);
    expect(timers).toHaveLength(1);
    change();
    await made.settled();
    expect(sent.flat()).toContainEqual(turn(1));
  });
});

describe("messages that were not given to an agent (ADR-0700)", () => {
  const A = `msg_${"a".repeat(24)}`;
  const B = `msg_${"b".repeat(24)}`;
  const returned = (deliveryId: string, sessionId: string | null = "juno") =>
    ({ deliveryId, outcome: "returned", sessionId, code: "owner_stopped" }) as const;

  /** The owner writes A, stops before it reaches the agent, and may write B. */
  async function stopped(writesB: boolean, reportFails = 0) {
    const made = link({ reportFails });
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

  it("take nothing of a still later message, however late they are told of", async () => {
    const { made, watch, did, end } = await stopped(true);
    await end("juno", [{ kind: "normal" }], [said("b is done"), finished]);
    made.sent("juno", undefined, true, "c", `msg_${"c".repeat(24)}`);
    await watch.reported(returned(A));
    await made.settled();
    expect(made.runs("juno")).toBe(true);
    await end("juno", [{ kind: "normal" }], [said("c is done"), finished]);
    expect(did.filter((each) => each.startsWith("ended"))).toEqual([
      "ended juno normal c is done done",
    ]);
    expect(made.runs("juno")).toBe(false);
  });

  // pli_38e87ef5 (Orin): a step of calls that failed as a whole took the message reports beside it.
  it("are passed on alone when the calls reported beside them cannot be taken", async () => {
    const { made, watch, did, reportSteps } = await stopped(false, 1);
    const written = (n: number) =>
      ({ deliveryId: `wrk_${n}`, outcome: "written", sessionId: "s", code: null }) as const;
    const [call, message, later] = await Promise.allSettled([
      watch.reported(written(1)),
      watch.reported(returned(A)),
      watch.reported(written(2)),
    ]);
    expect(call).toEqual({
      status: "rejected",
      reason: new Error("the registered projects cannot be read"),
    });
    expect(message).toEqual({ status: "fulfilled", value: true });
    expect(later).toEqual({ status: "fulfilled", value: true });
    expect(reportSteps).toEqual([1, 1]);
    expect(did).toContain(`returned pli_${"a".repeat(24)}`);
    expect(did).toContain("reported wrk_2 written");
    expect(made.runs("juno")).toBe(false);
  });

  it("count once when the app sends the same number again", async () => {
    const { made, did, end } = link();
    const watch = made.watch(() => undefined, NONE);
    made.sent("juno", undefined, true, "a", A);
    made.sent("juno", undefined, true, "a", A);
    await watch.reported(returned(A));
    expect(made.runs("juno")).toBe(false);
    made.sent("juno", undefined, true, "a", A);
    await end("juno", [{ kind: "normal" }], [said("done"), finished]);
    expect(did.at(-1)).toBe("ended juno normal done done");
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
