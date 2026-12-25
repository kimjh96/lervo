import type {
  HostedDecodedEvent,
  HostedStreamDecoder,
  HostedTurnEnd,
} from "@lervo/adapter-contract";
import { describe, expect, it, vi } from "vitest";

import { type CoreLinkHandlers, CoreLinkServer } from "../src/core-link-server.js";
import { TURN_END_WAIT_MS } from "../src/core-link-wait.js";
import type { RoomDelivery } from "../src/room-delivery.js";
import type { WorkLink } from "../src/work-link.js";

const TURN: RoomDelivery = {
  deliveryId: `wrk_${"a".repeat(24)}_1`,
  workspaceId: "wsp_room",
  agentId: "agt_juno",
  sessionId: null,
  text: "work",
};
const base64 = (text: string) => Buffer.from(text).toString("base64");
const finished: HostedDecodedEvent = { kind: "status", event: "turn_finished" };
const says = (text: string): HostedDecodedEvent => ({
  kind: "item",
  content: { kind: "agent_message", text } as never,
  createdAtMs: 1,
});

/** A server with a decoder the test scripts and a work link that writes down what it hears. */
async function serve(
  requests: readonly Record<string, unknown>[],
  outputs: {
    readonly events: HostedDecodedEvent[];
    readonly ends?: HostedTurnEnd[];
    readonly background?: { kind: string }[] | null;
    /** Where the provider took up work; a decoder without any reports none. */
    readonly uptakes?: number[];
  }[] = [],
  notices = false,
  /** Settles when the owner's words are kept. */
  kept: Promise<void> | null = null,
  /** The owner's words cannot be kept for a rule; an error is what keeping them throws. */
  wordsFail: boolean | Error = false,
  /** Settles when a turn's end is written to the records. */
  recorded: Promise<void> | null = null,
  /** What the server wrote, as it writes it. */
  written: Record<string, unknown>[] = [],
) {
  const did: string[] = [];
  /** The uptakes each output was passed on with. */
  const tookUp: (readonly number[] | null)[] = [];
  const logged: string[] = [];
  const kept_: object[] = [];
  const settled: object[] = [];
  const left = [...outputs];
  let now = left[0];
  const decoder = {
    send: (text: string) => ({
      input: new Uint8Array(),
      events: [{ kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 }],
    }),
    output: () => {
      now = left.shift();
      return now?.events ?? [];
    },
    takeTurnEnds: () => now?.ends ?? [],
    takeBackground: () => now?.background ?? null,
    ...(outputs.some(({ uptakes }) => uptakes !== undefined)
      ? { takeUptakes: () => now?.uptakes ?? [] }
      : {}),
    answer: () => ({ input: new Uint8Array([1]), events: [] }),
    takeReplies: () => new Uint8Array(),
    interrupt: () => {
      did.push("interrupt");
      return { input: new Uint8Array(), events: [] };
    },
  } as unknown as HostedStreamDecoder;
  let tell: (sessionId: string, code: string) => void = () => undefined;
  const work = {
    sent: (sessionId: string, deliveryId: string | undefined, owner: boolean) => {
      did.push(`sent ${sessionId} ${deliveryId ?? "-"} ${owner ? "owner" : "agent"}`);
      return owner ? kept : null;
    },
    placeOf: () => ({ given: [], ahead: 0, aheadBy: {} }),
    output: async (
      sessionId: string,
      _events: unknown,
      ends: HostedTurnEnd[],
      tasks: number | null,
      _answers: readonly string[],
      uptakes: readonly number[] | null,
    ) => {
      tookUp.push(uptakes);
      did.push(`output ${sessionId} ${ends.map(({ kind }) => kind).join(",")} ${tasks ?? "-"}`);
      if (ends.length > 0) await recorded;
      return ends.length > 0 ? [TURN] : [];
    },
    stop: async (sessionId: string) => {
      did.push(`stop ${sessionId}`);
      return sessionId !== "s9";
    },
    exited: (sessionId: string) => did.push(`exited ${sessionId}`),
    endedElsewhere: async (sessionId: string) => void did.push(`ended elsewhere ${sessionId}`),
    endedUnread: async (sessionId: string) => void did.push(`ended unread ${sessionId}`),
    unwatch: () => void did.push("unwatch"),
    reported: async ({ deliveryId, outcome }: { deliveryId: string; outcome: string }) =>
      Boolean(did.push(`reported ${deliveryId} ${outcome}`)),
    message: async (id: string) => (id.startsWith("msg_a") ? "The whole." : null),
    // Every delivered turn asks who sent it and how its conversation relates (ADR-0763).
    records: {
      senderOf: () => null,
      sentBy: async (texts: readonly (string | null)[]) => texts.map(() => null),
      lastWorked: async () => null,
    },
    watch: () => {
      // What cannot be saved while no session says anything.
      setTimeout(() => {
        tell("s2", "work_stop_unsaved");
        tell("s2", "work_next");
      }, 0);
      return {
        reported: async ({ deliveryId, outcome }: { deliveryId: string; outcome: string }) =>
          Boolean(did.push(`reported ${deliveryId} ${outcome}`)),
        stop: () => undefined,
      };
    },
  } as unknown as WorkLink;
  const handlers = {
    createDecoder: () => decoder,
    loadRoomContext: async () => ({
      workspaceId: "wsp_room",
      projectId: "prj_one",
      agentId: "agt_yuna",
      team: [
        { agentId: "agt_yuna", displayName: "Yuna", roleName: "Owner" },
        { agentId: "agt_juno", displayName: "Juno", roleName: "Engineer" },
      ],
      sessions: new Map([
        ["agt_yuna", "s1"],
        ["agt_juno", "s2"],
      ]),
    }),
    recordOutgrownCommand: async () => ({ status: "unknown_session" }),
    recordSessionExit: async () => ({}),
    recordTurnUsage: async () => "recorded",
    report: (line: string) => void logged.push(line),
    workLink: (notice: (sessionId: string, code: string) => void) => {
      tell = notice;
      if (notices) notice("s1", "work_message_unrecorded");
      return work;
    },
    keepOwnerWords: async (words: object) => {
      if (wordsFail) throw wordsFail instanceof Error ? wordsFail : new Error("the disk is full");
      kept_.push(words);
    },
    settleOwnerWords: async (message: object) => {
      if (wordsFail) throw wordsFail instanceof Error ? wordsFail : new Error("the disk is full");
      settled.push(message);
    },
  } as unknown as CoreLinkHandlers;
  const server = new CoreLinkServer(handlers, (line) => written.push(JSON.parse(line)));
  await server.serve(
    (async function* () {
      yield `${JSON.stringify({ kind: "decoder.open", id: 1, decoderId: "d1", provider: "claude", sessionId: "s1", deliveries: true })}\n`;
      for (const [at, request] of requests.entries()) {
        await new Promise((settle) => setTimeout(settle, 5));
        yield `${JSON.stringify({ id: at + 2, ...request })}\n`;
      }
    })(),
  );
  return {
    did,
    tookUp,
    logged,
    written,
    settled,
    words: kept_,
    answers: written.filter(({ kind }) => kind === "decoder.decoded"),
  };
}
const output = { kind: "decoder.output", decoderId: "d1", data: base64("x") };

describe("the core link and work records (ADR-0700)", () => {
  it("tells the owner's words from a call and from an older delivered turn", async () => {
    const { did } = await serve([
      { kind: "decoder.send", decoderId: "d1", text: "Please do this." },
      { kind: "decoder.send", decoderId: "d1", text: "x", deliveryId: TURN.deliveryId },
      { kind: "decoder.send", decoderId: "d1", text: "[Lervo room] From Juno (Engineer):\nhello" },
    ]);
    expect(did).toEqual(["sent s1 - owner", `sent s1 ${TURN.deliveryId} agent`, "sent s1 - agent"]);
  });

  it("gives the owner's words to the session only once they are kept for their record", async () => {
    let keep = () => {};
    const order: string[] = [];
    const kept = new Promise<void>((settle) => {
      keep = () => (order.push("kept"), settle());
    });
    setTimeout(() => keep(), 60);
    const { written } = await serve(
      [
        { kind: "decoder.send", decoderId: "d1", text: "Please do this." },
        { kind: "decoder.send", decoderId: "d1", text: "x", deliveryId: TURN.deliveryId },
      ],
      [],
      false,
      kept,
    );
    expect(order).toEqual(["kept"]);
    // The call after it needs nothing kept, so its answer is written first.
    expect(written.slice(-2).map(({ id }) => id)).toEqual([3, 2]);
  });

  it("passes on how a turn ended, and answers with the turns that are due", async () => {
    const { did, answers } = await serve(
      [output, output],
      [
        { events: [says("working")] },
        { events: [says("done"), finished], ends: [{ kind: "normal" }] },
      ],
    );
    expect(did).toEqual(["output s1  -", "output s1 normal -"]);
    expect(answers.at(-1)!.deliveries).toEqual([TURN]);
    expect(answers.at(-2)!.deliveries ?? []).toEqual([]);
  });

  // pli_809926fe: on 2026-12-04 a turn's end that took the records longer than the session host's
  // 30 s went unanswered, its finish was lost with it, and the idle sessions of Orin and Bora were
  // held as working, so the calls the core gave them 1,133 times were never written.
  it("answers a turn's end within its bound however long the records take", async () => {
    vi.useFakeTimers();
    try {
      let record = () => {};
      const recorded = new Promise<void>((settle) => (record = settle));
      const written: Record<string, unknown>[] = [];
      const answered = () => written.filter(({ kind }) => kind === "decoder.decoded");
      const serving = serve(
        [output],
        [{ events: [says("done"), finished], ends: [{ kind: "normal" }] }],
        false,
        null,
        false,
        recorded,
        written,
      );
      await vi.advanceTimersByTimeAsync(TURN_END_WAIT_MS - 1);
      expect(answered().map(({ id }) => id)).toEqual([1]);
      await vi.advanceTimersByTimeAsync(10);
      // The answer at the bound says that the end is late (rule_71ba2fb3, pli_a3d629b1).
      expect(answered().at(-1)).toMatchObject({
        id: 2,
        events: [{ content: { kind: "lervo_notice", code: "work_turn_late" } }, {}, finished],
      });
      expect(answered().at(-1)!.deliveries ?? []).toEqual([]);
      // The records are written after all; the turns they start go to an app that watches.
      record();
      const { did } = await serving;
      expect(did).toEqual(["output s1 normal -"]);
      expect(answered()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("calls nobody for a name in an agent's text", async () => {
    const { answers } = await serve(
      [output],
      [{ events: [says("@Juno thanks, nothing to do."), finished] }],
    );
    expect(answers.at(-1)!.deliveries ?? []).toEqual([]);
  });

  it("counts the commands and subagents that still run, not a watch", async () => {
    const { did } = await serve(
      [output, output, output],
      [
        {
          events: [],
          background: [{ kind: "command" }, { kind: "subagent" }, { kind: "monitor" }],
        },
        { events: [], background: [{ kind: "monitor" }] },
        { events: [], background: null },
      ],
    );
    expect(did).toEqual(["output s1  2", "output s1  0", "output s1  -"]);
  });

  it("passes on the owner's stop, and a process that ended", async () => {
    const { did } = await serve([
      { kind: "decoder.interrupt", decoderId: "d1" },
      { kind: "session.exited", sessionId: "s1", exitCode: 0 },
    ]);
    expect(did).toEqual(["stop s1", "interrupt", "exited s1"]);
  });

  it("takes a stop once from an app that tells of it, and answers whether it was saved", async () => {
    const { did, written } = await serve([
      { kind: "session.stopped", sessionId: "s1" },
      { kind: "decoder.interrupt", decoderId: "d1" },
      { kind: "session.stopped", sessionId: "s9" },
    ]);
    // The stopped session's decoder hears of it too, so the turn's end reads as stopped.
    expect(did).toEqual(["interrupt", "stop s1", "interrupt", "stop s9"]);
    expect(written.find(({ id }) => id === 2)).toEqual({ kind: "core.result", id: 2, result: {} });
    expect(written.find(({ id }) => id === 4)).toMatchObject({
      kind: "core.failed",
      code: "work_stop_unsaved",
    });
  });

  it("stops giving calls out once the app asks another process for the turns, and says so once (pli_3c8d04bb)", async () => {
    const { did, logged, written } = await serve([{ kind: "turns.unwatch" }]);
    expect(did).toEqual(["unwatch"]);
    expect(logged.filter((line) => line.startsWith("work_calls_unwatched"))).toEqual([
      "work_calls_unwatched",
    ]);
    expect(written.find(({ id }) => id === 2)).toEqual({ kind: "core.result", id: 2, result: {} });
  });

  it("passes on a turn that ended on the core it replaced, and answers once it is passed on (pli_18bc49f9)", async () => {
    const { did, written } = await serve([{ kind: "turns.ended", sessionId: "s1" }]);
    expect(did).toEqual(["ended elsewhere s1"]);
    expect(written.find(({ id }) => id === 2)).toEqual({ kind: "core.result", id: 2, result: {} });
  });

  it("passes on that no core read a turn's end, apart from one a core judged (pli_aac69cff)", async () => {
    const { did, written } = await serve([
      { kind: "turns.ended", sessionId: "s1", unread: true },
      { kind: "turns.ended", sessionId: "s2", unread: false },
    ]);
    expect(did).toEqual(["ended unread s1", "ended elsewhere s2"]);
    expect(written.find(({ id }) => id === 2)).toEqual({ kind: "core.result", id: 2, result: {} });
  });

  it("passes on where the provider took up work, and says when the decoder cannot tell", async () => {
    const telling = await serve([output, output], [{ events: [], uptakes: [0] }, { events: [] }]);
    expect(telling.tookUp).toEqual([[0], []]);
    const silent = await serve([output], [{ events: [] }]);
    expect(silent.tookUp).toEqual([null]);
  });

  it("shows once, in the conversation, what could not be saved", async () => {
    const { answers } = await serve([output, output], [{ events: [] }, { events: [] }], true);
    const lines = answers.map(({ events }) => (events as HostedDecodedEvent[]).length);
    expect(lines.slice(1)).toEqual([1, 0]);
    expect(answers[1]!.events).toMatchObject([
      { kind: "item", content: { kind: "lervo_notice", code: "work_message_unrecorded" } },
    ]);
  });

  it("answers the app that asks for turns", async () => {
    const { written } = await serve([{ kind: "turns.watch", running: [], unknown: [] }]);
    expect(written.find(({ id }) => id === 2)).toEqual({ kind: "core.result", id: 2, result: {} });
  });

  it("tells a conversation at once what could not be saved, though no session says anything", async () => {
    const watch = { kind: "turns.watch", running: [], unknown: [] };
    const idle = { kind: "core.command", command: "nothing" };
    const { written, answers } = await serve([{ ...watch, notices: true }, idle]);
    expect(written.filter(({ kind }) => kind === "core.notices")).toMatchObject([
      { notices: [{ sessionId: "s2", code: "work_stop_unsaved", parameters: {} }] },
    ]);
    expect(answers).toHaveLength(1);
    // An app that does not say it reads them would drop the link on a message it does not know.
    const older = await serve([watch, idle]);
    expect(older.written.filter(({ kind }) => kind === "core.notices")).toEqual([]);
    // `work_next` goes only to an app that says it reads it; another shows it as a warning.
    const reads = await serve([{ ...watch, notices: true, nextSteps: true }, idle]);
    expect(
      reads.written
        .filter(({ kind }) => kind === "core.notices")
        .flatMap(({ notices }) => notices as { code: string }[])
        .map(({ code }) => code),
    ).toEqual(["work_stop_unsaved", "work_next"]);
  });

  it("gives the owner's words although they cannot be kept for a rule, and says so", async () => {
    const message = `msg_${"a".repeat(24)}`;
    const { written, answers } = await serve(
      [
        { kind: "turns.watch", running: [], unknown: [], notices: true },
        { kind: "decoder.send", decoderId: "d1", text: "Please do this.", messageId: message },
      ],
      [],
      false,
      null,
      true,
    );
    expect(answers).toHaveLength(2);
    expect(written.filter(({ kind }) => kind === "core.notices")).toContainEqual({
      kind: "core.notices",
      notices: [
        expect.objectContaining({ sessionId: "s1", code: "owner_words_unsaved", parameters: {} }),
      ],
    });
  });

  it("shows and logs why the owner's words were not kept, where they are kept and settled (pli_13092416)", async () => {
    const message = `msg_${"a".repeat(24)}`;
    const full = Object.assign(new Error("save failed", { cause: new Error("no space") }), {
      code: "ENOSPC",
    });
    const report = { kind: "turns.report", sessionId: "s1", deliveryId: message };
    const { written, logged } = await serve(
      [
        { kind: "turns.watch", running: [], unknown: [], notices: true },
        { kind: "decoder.send", decoderId: "d1", text: "Please do this.", messageId: message },
        { ...report, outcome: "written" },
      ],
      [],
      false,
      null,
      full,
    );
    const shown = written
      .filter(({ kind }) => kind === "core.notices")
      .flatMap(({ notices }) => notices as { code: string; parameters: object }[])
      .filter(({ code }) => code === "owner_words_unsaved");
    expect(shown.map(({ parameters }) => parameters)).toEqual([
      { code: "ENOSPC" },
      { code: "ENOSPC" },
    ]);
    expect(logged.filter((line) => line.includes("owner_words_unsaved"))).toEqual([
      'work_save_failed notice=owner_words_unsaved try=2 error=Error:ENOSPC "save failed" cause=Error "no space"',
      'work_save_failed notice=owner_words_unsaved try=2 error=Error:ENOSPC "save failed" cause=Error "no space"',
    ]);
  });

  it("says of each numbered message whether its agent got it, and of no other turn", async () => {
    const [first, second, third] = [
      `msg_${"a".repeat(24)}`,
      `msg_${"b".repeat(24)}`,
      `msg_${"c".repeat(24)}`,
    ];
    const report = { kind: "turns.report", sessionId: "s1" };
    const { settled } = await serve([
      { ...report, deliveryId: first, outcome: "returned", code: "owner_stopped" },
      { kind: "turns.watch", running: [], unknown: [] },
      { ...report, deliveryId: second, outcome: "written" },
      { ...report, deliveryId: third, outcome: "unknown", code: "session_ended" },
      { ...report, deliveryId: TURN.deliveryId, outcome: "written" },
    ]);
    expect(settled).toEqual([
      { messageId: first, outcome: "returned" },
      { messageId: second, outcome: "written" },
      { messageId: third, outcome: "unknown" },
    ]);
  });

  it("takes a report although the owner's words cannot be settled, and says so", async () => {
    const message = `msg_${"a".repeat(24)}`;
    const report = { kind: "turns.report", sessionId: "s1", deliveryId: message };
    const { did, written } = await serve(
      [
        { ...report, outcome: "returned", code: "owner_stopped" },
        { kind: "turns.watch", running: [], unknown: [], notices: true },
        { ...report, outcome: "written" },
      ],
      [],
      false,
      null,
      true,
    );
    expect(did.filter((line) => line.startsWith("reported"))).toEqual([
      `reported ${message} returned`,
      `reported ${message} written`,
    ]);
    expect(written.filter(({ kind }) => kind === "core.failed")).toEqual([]);
    expect(written.filter(({ kind }) => kind === "core.notices")).toContainEqual({
      kind: "core.notices",
      notices: [expect.objectContaining({ sessionId: "s1", code: "owner_words_unsaved" })],
    });
  });

  it("reads a whole kept message by its number, and names one it does not have", async () => {
    const { written } = await serve([
      { kind: "message.read", messageId: `msg_${"a".repeat(24)}` },
      { kind: "message.read", messageId: `msg_${"b".repeat(24)}` },
    ]);
    expect(written.find(({ id }) => id === 2)).toMatchObject({ result: { text: "The whole." } });
    expect(written.find(({ id }) => id === 3)).toMatchObject({
      kind: "core.failed",
      code: "message_unknown",
    });
  });

  it("keeps what the owner wrote or chose by its number, and nothing without one", async () => {
    const [first, second] = [`msg_${"a".repeat(24)}`, `msg_${"b".repeat(24)}`];
    const ask = { kind: "decoder.answer", decoderId: "d1", requestId: "r1" };
    const { words } = await serve([
      {
        kind: "decoder.send",
        decoderId: "d1",
        text: "Please do this.",
        messageId: first,
        pressedAtMs: 7,
      },
      { kind: "decoder.send", decoderId: "d1", text: "x", deliveryId: TURN.deliveryId },
      { kind: "decoder.send", decoderId: "d1", text: "From an older app" },
      { ...ask, answers: { "Keep it?": "Keep both" }, messageId: second },
      { ...ask, answers: { "Keep it?": "No number" } },
    ]);
    expect(words).toEqual([
      {
        sessionId: "s1",
        messageId: first,
        text: "Please do this.",
        question: null,
        pressedAtMs: 7,
      },
      { sessionId: "s1", messageId: second, text: "Keep both", question: "Keep it?" },
    ]);
  });
});
