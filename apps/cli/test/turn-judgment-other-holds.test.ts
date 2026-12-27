// The second `Stop` of a turn another check held (pli_8ee6ff29). On 2026-12-26 the turns of one
// installed day wrote 94 messages in 69 turns after such a hold, and no judgment read them: the
// first `Stop` had closed the open-turn marker, and its entry was not marked held.
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sha256 } from "@lervo/repository-knowledge";
import {
  readSendBackRecords,
  readTurnJudgments,
  readUnrecordedTurnJudgments,
  TURN_JUDGMENT_PENDING_MS,
  uncheckedLaterWords,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";

import { assistant, now, record, removeRoots, setUp } from "./turn-judgment-fixture.js";

afterEach(removeRoots);

const prompt = (id: string) =>
  JSON.stringify({
    type: "user",
    uuid: `u-${id}`,
    promptId: id,
    turnPromptId: id,
    promptSource: "sdk",
    message: { content: [{ type: "text", text: "@Noel 확인해 주세요." }] },
  });
const feedback = (id: string) =>
  JSON.stringify({
    type: "user",
    isMeta: true,
    promptId: id,
    message: { content: "Stop hook feedback:\nName the next step." },
  });
const promptKey = (id: string) => sha256(`claude\0session-1\0prompt:${id}`);
const secondStop = new Date(now.getTime() + 20_000);

/** The session's marked turn, started by `p-1` after an earlier turn of `p-0`. */
async function markedTurn() {
  const turn = await setUp({
    lines: [
      prompt("p-0"),
      assistant("m0", "먼저 한 턴이에요."),
      prompt("p-1"),
      assistant("m1", "확인했어요."),
    ],
    markerOffset: 2,
  });
  const path = resolve(turn.root, "session.jsonl");
  return { ...turn, input: { ...turn.input, transcriptPath: path }, path };
}
type Turn = Awaited<ReturnType<typeof markedTurn>>;

/** Another check holds the turn, which writes one more message and stops again. */
async function stopAgain({ closeMarker, transcript, ports, input }: Turn) {
  closeMarker();
  transcript.lines.push(feedback("p-1"), assistant("m2", "Now the English."));
  ports.now = () => secondStop;
  await turnJudgmentAtReenteredStop({ ...input, lastAssistantMessage: "Now the English." }, ports);
}

/** A clean entry the record already holds, of the session's earlier turn unless said otherwise. */
const recorded = (
  turnKey: string,
  transcript: TurnJudgmentEntry["transcript"],
  extra: Partial<TurnJudgmentEntry> = {},
): TurnJudgmentEntry => {
  const at = new Date(now.getTime() - 60_000).toISOString();
  return {
    turnKey,
    at,
    updatedAt: at,
    agentId: "agt_noel",
    sessionDigest: sha256("session-1"),
    turnDigest: sha256(turnKey),
    provider: "claude",
    judge: { provider: "claude", model: "haiku" },
    status: "judged",
    rules: [],
    violations: [],
    transcript,
    ...extra,
  };
};
const seed = ({ root }: Turn, entries: TurnJudgmentEntry[]) =>
  writeTurnJudgments(root, entries, { now, waitMs: 1_000 });

describe("the second Stop of a turn another check held", () => {
  it("judges what the turn wrote after the hold, on the entry its first Stop recorded", async () => {
    const turn = await markedTurn();
    await seed(turn, [recorded("turn-before", { path: turn.path, start: 0, end: 2 })]);
    expect(await turnJudgmentAtStop(turn.input, turn.ports)).toBeNull();
    await stopAgain(turn);
    const [before, own, ...rest] = await readTurnJudgments(turn.root, secondStop);
    expect(rest).toEqual([]);
    expect(before!.afterHold).toBeUndefined();
    expect(own).toMatchObject({
      status: "judged",
      violations: [],
      transcript: { start: 2, end: 4 },
      afterHold: {
        status: "judged",
        transcript: { start: 4, end: 6 },
        violations: [{ quote: "Now the English." }],
      },
    });
    expect(own!.held).not.toBe(true);
  });

  it("judges it once: a later Stop of the turn makes no call and changes nothing", async () => {
    const turn = await markedTurn();
    await turnJudgmentAtStop(turn.input, turn.ports);
    await stopAgain(turn);
    const calls = turn.opened();
    const before = await record(turn.root);
    await stopAgain(turn);
    expect(turn.opened()).toBe(calls);
    expect(await record(turn.root)).toEqual(before);
    expect(await readUnrecordedTurnJudgments(turn.root, secondStop, 60_000)).toEqual([]);
  });

  it("judges a turn its first Stop never recorded whole, and leaves an earlier held turn alone", async () => {
    const turn = await markedTurn();
    const earlier = recorded("turn-before", { path: turn.path, start: 0, end: 2 }, { held: true });
    await seed(turn, [earlier]);
    await stopAgain(turn);
    const [before, own] = await readTurnJudgments(turn.root, secondStop);
    expect(before).toEqual(earlier);
    expect(own).toMatchObject({
      turnKey: promptKey("p-1"),
      transcript: { start: 2, end: 6 },
      violations: [{ quote: "Now the English." }],
    });
    expect(own!.held).not.toBe(true);
  });

  it.each([
    ["another transcript", { path: "/other/session.jsonl", start: 0, end: 90 }, {}],
    ["another session", null, { sessionDigest: sha256("session-2") }],
  ])("takes no entry of %s that reads past its prompt", async (_name, transcript, extra) => {
    const turn = await markedTurn();
    const other = recorded(
      "turn-other",
      transcript ?? { path: turn.path, start: 0, end: 90 },
      extra,
    );
    await seed(turn, [other]);
    await stopAgain(turn);
    const [first, own] = await readTurnJudgments(turn.root, secondStop);
    expect(first).toEqual(other);
    expect(own!.turnKey).toBe(promptKey("p-1"));
  });

  it("notes the turn, and judges nothing, when an entry without a position may be its own", async () => {
    const turn = await markedTurn();
    const unplaced = recorded("turn-unplaced", null);
    await seed(turn, [unplaced]);
    await stopAgain(turn);
    expect(turn.opened()).toBe(0);
    expect(await readTurnJudgments(turn.root, secondStop)).toEqual([unplaced]);
    expect(await readUnrecordedTurnJudgments(turn.root, secondStop, 60_000)).toHaveLength(1);
  });

  it("judges from the latest of the session's entries that read past the prompt", async () => {
    const turn = await markedTurn();
    const older = recorded("turn-older", { path: turn.path, start: 2, end: 3 });
    const latest = recorded(
      "turn-latest",
      { path: turn.path, start: 3, end: 4 },
      { at: new Date(now.getTime() - 30_000).toISOString() },
    );
    await seed(turn, [older, latest]);
    await stopAgain(turn);
    const [first, second, ...rest] = await readTurnJudgments(turn.root, secondStop);
    expect(rest).toEqual([]);
    expect(first).toEqual(older);
    expect(second).toMatchObject({
      turnKey: "turn-latest",
      afterHold: { status: "judged", transcript: { start: 4, end: 6 } },
    });
  });

  it("leaves the stretch for the resident when it is ended during its calls", async () => {
    const turn = await markedTurn();
    await turnJudgmentAtStop(turn.input, turn.ports);
    let ended!: () => void;
    const calling = new Promise<void>((resolveCall) => (ended = resolveCall));
    // A provider that ends the hook during a call: the call never returns.
    turn.ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: () => {
        ended();
        return new Promise(() => {});
      },
    });
    void stopAgain(turn);
    await calling;
    const running = await readTurnJudgments(turn.root, secondStop);
    expect(running[0]!.afterHold).toMatchObject({ status: "pending", violations: [] });
    expect(uncheckedLaterWords(running, new Map())).toEqual(new Map());
    const later = new Date(secondStop.getTime() + TURN_JUDGMENT_PENDING_MS + 1);
    const [left] = await readTurnJudgments(turn.root, later);
    // `transcript` and `at` are what the resident needs to judge it.
    expect(left!.afterHold).toEqual({
      status: "unchecked",
      reason: "hook_ended",
      violations: [],
      transcript: { path: turn.path, start: 4, end: 6 },
      at: secondStop.toISOString(),
    });
    expect([...uncheckedLaterWords([left!], new Map()).values()]).toEqual(["hook_ended"]);
  });

  it("is judged and sent back once when several Stops of the turn run together", async () => {
    const turn = await markedTurn();
    await turnJudgmentAtStop(turn.input, turn.ports);
    const calls = turn.opened();
    turn.closeMarker();
    turn.transcript.lines.push(feedback("p-1"), assistant("m2", "Now the English."));
    turn.ports.now = () => secondStop;
    const stop = () =>
      turnJudgmentAtReenteredStop(
        { ...turn.input, lastAssistantMessage: "Now the English." },
        turn.ports,
      );
    await Promise.all([stop(), stop(), stop()]);
    expect(turn.opened() - calls).toBe(1);
    const [own, ...rest] = await readTurnJudgments(turn.root, secondStop);
    expect(rest).toEqual([]);
    expect(own!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Now the English." }],
    });
    const { records } = await readSendBackRecords(turn.root, now);
    expect(records).toHaveLength(1);
  });
});
