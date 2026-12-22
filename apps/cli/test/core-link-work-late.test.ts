import type { HostedDecodedEvent, HostedStreamDecoder } from "@lervo/adapter-contract";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CoreLinkHandlers } from "../src/core-link-handlers.js";
import { TURN_END_WAIT_MS } from "../src/core-link-wait.js";
import { CoreLinkWork } from "../src/core-link-work.js";
import type { RoomDelivery } from "../src/room-delivery.js";
import type { TurnPlace, WorkLink } from "../src/work-link.js";

const TURN: RoomDelivery = {
  deliveryId: `wrk_${"a".repeat(24)}_1`,
  workspaceId: "wsp_room",
  agentId: "agt_juno",
  sessionId: null,
  text: "work",
};

/** The code of a Lervo notice that rides an answer, or what else the line is. */
const codeOf = (line: HostedDecodedEvent): string =>
  line.kind === "item" && line.content.kind === "lervo_notice" ? line.content.code : line.kind;

interface Records {
  readonly settle: (turns: readonly RoomDelivery[]) => void;
  readonly fail: (error: Error) => void;
}

/** How a late line names session s1 whose turn was of `given`, behind `ahead` steps of `by`. */
const placed = (given: string, ahead: number, by = `end:${ahead}`) =>
  `session=${sha256("s1")} given=${given} ahead=${ahead} ahead_by=${ahead === 0 ? "none" : by}`;

/**
 * The core link's work side with a work link whose records the test settles, and a log that
 * writes down each line. Each answer keeps the turns it gave and the codes of the lines it carried.
 * Each output is read as standing where `places` says its session's does, then queues one step.
 */
function linked(places: Map<string, TurnPlace> = new Map()) {
  const reported: string[] = [];
  const records: Records[] = [];
  const link = {
    placeOf: (session: string) => places.get(session) ?? { given: [], ahead: 0, aheadBy: {} },
    output: (session: string) => {
      const ahead = (places.get(session)?.ahead ?? 0) + 1;
      places.set(session, { given: [], ahead, aheadBy: { end: ahead } });
      return new Promise<readonly RoomDelivery[]>((settle, fail) => records.push({ settle, fail }));
    },
    exited: () => undefined,
  } as unknown as WorkLink;
  const handlers: Pick<CoreLinkHandlers, "workLink" | "report"> = {
    workLink: () => link,
    report: (line) => void reported.push(line),
  };
  const work = new CoreLinkWork(handlers, () => undefined);
  const decoder = { takeTurnEnds: () => [{ kind: "normal" }] } as unknown as HostedStreamDecoder;
  const answers: { session: string; turns: readonly RoomDelivery[]; codes: string[] }[] = [];
  /** A session's output that ends a turn, answered as the core link answers it. */
  const end = (session = "s1"): Records => {
    const due = work.due(session, decoder, [], null);
    if (due === null) throw new Error("the output ended no turn");
    work.answerEnd(due, (turns) =>
      answers.push({
        session,
        turns,
        codes: work.lines(session).map(codeOf),
      }),
    );
    return records.at(-1)!;
  };
  /** The session's process ends, as the core link learns it. */
  const exited = (session = "s1") => work.exited(session);
  return { reported, answers, end, exited };
}

/** Past the bound of the answer to a turn's end. */
const pastBound = () => vi.advanceTimersByTimeAsync(TURN_END_WAIT_MS);

// pli_a3d629b1: on 2026-12-17 the core read a 2.4 GB transcript for each record change, turn ends
// waited behind it for minutes, and each answer went at the bound with no names and no word that
// they were late, so @Name lost its work popover and nothing said why (rule_71ba2fb3).
describe("a turn's end the records hold past the bound", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is told in its conversation on the answer, and logged with how long the records took", async () => {
    const { reported, answers, end } = linked();
    const records = end();
    await vi.advanceTimersByTimeAsync(TURN_END_WAIT_MS - 1);
    expect(answers).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(answers).toEqual([{ session: "s1", turns: [], codes: ["work_turn_late"] }]);
    expect(reported).toEqual([`work_turn_late ${placed("none", 0)} waited_ms=${TURN_END_WAIT_MS}`]);
    // The end is written later; the turns it starts go to an app that watches, never on the answer.
    await vi.advanceTimersByTimeAsync(2_000);
    records.settle([TURN]);
    await vi.advanceTimersByTimeAsync(0);
    expect(reported.at(-1)).toBe(
      `work_turn_late_settled ${placed("none", 0)} took_ms=${TURN_END_WAIT_MS + 2_000} outcome=given`,
    );
    expect(answers).toHaveLength(1);
  });

  it("says nothing of an end the records hold within the bound", async () => {
    const { reported, answers, end } = linked();
    end().settle([TURN]);
    await pastBound();
    expect(answers).toEqual([{ session: "s1", turns: [TURN], codes: [] }]);
    expect(reported).toEqual([]);
  });

  it("tells a stretch of late ends once per conversation, and again after one is on time", async () => {
    const { reported, answers, end } = linked();
    end();
    await pastBound();
    end();
    await pastBound();
    end("s2");
    await pastBound();
    end().settle([]);
    await pastBound();
    const failed = end();
    await pastBound();
    expect(answers.map(({ session, codes }) => `${session} ${codes.join(",")}`)).toEqual([
      "s1 work_turn_late",
      "s1 ",
      "s2 work_turn_late",
      "s1 ",
      "s1 work_turn_late",
    ]);
    // Every miss is logged, the ones the conversation is not told again too.
    expect(reported.filter((line) => line.startsWith("work_turn_late "))).toHaveLength(4);
    failed.fail(new Error("the store cannot be read"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reported.at(-1)).toBe(
      `work_turn_late_settled ${placed("none", 3)} took_ms=${TURN_END_WAIT_MS} outcome=rejected`,
    );
  });

  // pli_17bfc1cb: 108 late ends from 04:34:52Z to 05:36Z on 2026-12-18 logged only how long they
  // waited, so none could be traced to its session, its calls, or what it waited behind.
  it("names the session's digest, what its turn was of, and the steps before it, read before the output", async () => {
    const call = `wrk_${"b".repeat(24)}_2`;
    const aheadBy = { report: 2, look: 1 };
    const places = new Map([["s1", { given: [call, "msg_owner"], ahead: 3, aheadBy }]]);
    const { reported, end } = linked(places);
    const records = end();
    await pastBound();
    records.settle([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(reported).toEqual([
      `work_turn_late ${placed(`${call},msg_owner`, 3, "look:1,report:2")} waited_ms=${TURN_END_WAIT_MS}`,
      `work_turn_late_settled ${placed(`${call},msg_owner`, 3, "look:1,report:2")} took_ms=${TURN_END_WAIT_MS} outcome=given`,
    ]);
    expect(reported.join("\n")).not.toContain("=s1 ");
  });

  // pli_de01bf8e: a late stretch outlived its session, so the set grew with every session that
  // exited late, and a session resumed under its ID was never told of a late end again.
  it("ends a session's late stretch when its process exits", async () => {
    const { answers, end, exited } = linked();
    end();
    await pastBound();
    exited();
    end();
    await pastBound();
    expect(answers.map(({ codes }) => codes.join(","))).toEqual([
      "work_turn_late",
      "work_turn_late",
    ]);
  });
});
