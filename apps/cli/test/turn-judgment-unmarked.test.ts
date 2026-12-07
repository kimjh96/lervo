// A turn whose prompt opened no open-turn marker (pli_068f83c0): a prompt answered from the
// cached base, or degraded when its context preparation ran past the hook's deadline, records no
// context, so its `Stop` finds no marker. On the host's record of 2026-12-07, 33 entries were named
// by `unmarked:<time>` with no transcript range, Yuna's at 13:50:56 among them.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { sha256 } from "@lervo/repository-knowledge";
import {
  readTurnJudgments,
  readUnrecordedTurnJudgments,
  TURN_JUDGMENT_RECORD_PATH,
} from "@lervo/repository-knowledge-runtime";

import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";

import { assistant, now, record, removeRoots, setUp } from "./turn-judgment-fixture.js";

afterEach(removeRoots);

/** A prompt as Claude Code 2.1.330 records it. */
const prompt = (id: string, text = "[Lervo room] From Yuna: @Noel 확인해 주세요.") =>
  JSON.stringify({
    type: "user",
    uuid: `u-${id}`,
    promptId: id,
    turnPromptId: id,
    promptSource: "sdk",
    message: { content: [{ type: "text", text }] },
  });
/** A tool result and a held `Stop`'s feedback carry the prompt's `promptId` and start no turn. */
const toolResult = (id: string) =>
  JSON.stringify({
    type: "user",
    promptId: id,
    message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
  });
const feedback = (id: string) =>
  JSON.stringify({
    type: "user",
    isMeta: true,
    promptId: id,
    message: { content: "Stop hook feedback:\nEnglish." },
  });
const promptKey = (id: string) => sha256(`claude\0session-1\0prompt:${id}`);

/** A session whose current turn, started by `p-1`, opened no marker. */
async function unmarkedTurn(
  lines: string[],
  options: Omit<Parameters<typeof setUp>[0], "lines"> = {},
) {
  const turn = await setUp({ lines, ...options });
  turn.closeMarker();
  const path = resolve(turn.root, "session.jsonl");
  return { ...turn, input: { ...turn.input, transcriptPath: path }, path };
}

describe("a turn whose prompt opened no open-turn marker", () => {
  it("is named by its prompt and judged from it, as Yuna's at 13:50:56 on 2026-12-07 was not", async () => {
    const { ports, input, root, path } = await unmarkedTurn([
      prompt("p-0"),
      assistant("m0", "Earlier English."),
      prompt("p-1"),
      assistant("m1", "확인했어요."),
      toolResult("p-1"),
      assistant("m2", "Now the English."),
    ]);
    expect(await turnJudgmentAtStop(input, ports)).toContain("Now the English.");
    expect(await record(root)).toMatchObject([
      {
        turnKey: promptKey("p-1"),
        turnDigest: sha256("prompt:p-1"),
        held: true,
        transcript: { path, start: 2, end: 6 },
        violations: [{ quote: "Now the English." }],
      },
    ]);
  });

  it("is found by its key at its second Stop, which judges what it wrote after the hold", async () => {
    const { ports, input, root, transcript } = await unmarkedTurn([
      prompt("p-1"),
      assistant("m1", "Now the English."),
    ]);
    await turnJudgmentAtStop(input, ports);
    // The first Stop could not record a later turn of the session, so the session's newest entry
    // is not taken: only the turn's own key finds it.
    await ports.noteUnrecorded(root, {
      at: new Date(now.getTime() + 10_000).toISOString(),
      sessionDigest: sha256("session-1"),
      agentId: "agt_noel",
    });
    transcript.lines.push(feedback("p-1"), assistant("m2", "영어를 고쳤어요."));
    // Later than the first Stop, as a real second Stop runs.
    const secondStop = new Date(now.getTime() + 20_000);
    ports.now = () => secondStop;
    await turnJudgmentAtReenteredStop(
      { ...input, lastAssistantMessage: "영어를 고쳤어요." },
      ports,
    );
    expect(await readTurnJudgments(root, secondStop)).toMatchObject([
      {
        turnKey: promptKey("p-1"),
        transcript: { start: 0, end: 2 },
        afterHold: { status: "judged", violations: [] },
      },
    ]);
  });

  it("is judged again by the session's next Stop when its check did not finish", async () => {
    const first = await unmarkedTurn([prompt("p-1"), assistant("m1", "Running the checks now.")], {
      ask: async () => ({ status: "failed", reason: "timeout" }),
    });
    expect(await turnJudgmentAtStop(first.input, first.ports)).toBeNull();
    expect(await record(first.root)).toMatchObject([
      { status: "unchecked", reason: "timeout", transcript: { start: 0, end: 2 } },
    ]);
    first.transcript.lines.push(prompt("p-2"), assistant("m2", "다음 턴이에요."));
    const next = await setUp({ lines: [] });
    next.closeMarker();
    const later = new Date(now.getTime() + 60_000);
    next.ports.now = () => later;
    expect(await turnJudgmentAtStop(first.input, next.ports)).toContain(
      "of an earlier turn that ended at",
    );
    const [earlier, own] = await readTurnJudgments(first.root, later);
    expect(earlier).toMatchObject({
      turnKey: promptKey("p-1"),
      status: "judged",
      violations: [{ quote: "Running the checks now." }],
    });
    expect(own).toMatchObject({ turnKey: promptKey("p-2"), transcript: { start: 2, end: 4 } });
  });

  it("is judged once when another first Stop of the same prompt comes", async () => {
    const { ports, input, root } = await unmarkedTurn([
      prompt("p-1"),
      assistant("m1", "Now the English."),
    ]);
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    const recorded = await record(root);
    ports.now = () => new Date(now.getTime() + 20_000);
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(await record(root)).toEqual(recorded);
  });

  it("is noted, not judged, when the record it would be found in cannot be read (ADR-0757)", async () => {
    const { ports, input, root, opened } = await unmarkedTurn([
      prompt("p-1"),
      assistant("m1", "Now the English."),
    ]);
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, "{torn");
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(opened()).toBe(0);
    expect(await readFile(file, "utf8")).toBe("{torn");
    expect(await readUnrecordedTurnJudgments(root, now, 60_000)).toHaveLength(1);
  });

  it("is judged whole by no second Stop that finds no entry of it", async () => {
    // A marked turn's first Stop recorded it under the marker's key and closed the marker; a check
    // other than the judgment held it, so its entry is not held.
    const { ports, input, root, closeMarker, transcript } = await setUp({
      lines: [prompt("p-1"), assistant("m1", "확인했어요.")],
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    closeMarker();
    transcript.lines.push(feedback("p-1"), assistant("m2", "Now the English."));
    ports.now = () => new Date(now.getTime() + 20_000);
    const path = resolve(root, "session.jsonl");
    await turnJudgmentAtReenteredStop({ ...input, transcriptPath: path }, ports);
    const entries = await record(root);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ status: "judged", violations: [] });
    expect(entries[0]!.held).not.toBe(true);
  });

  it("is named by the Stop's time on a provider whose transcript shows no prompt", async () => {
    const { ports, input, root } = await unmarkedTurn(
      [prompt("p-1"), assistant("m1", "Now the English.")],
      {
        reading: (({ turnPrompt: _omitted, ...rest }) => rest)(claudeKnowledge),
        lastAssistantMessage: "Now the English.",
      },
    );
    await turnJudgmentAtStop(input, ports);
    expect(await record(root)).toMatchObject([
      {
        turnKey: sha256(`claude\0session-1\0unmarked:${now.toISOString()}`),
        basis: "last_message",
        transcript: null,
      },
    ]);
  });
});
