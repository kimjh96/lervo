import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { enqueueInstructionCapture } from "../src/instruction-capture-queue.js";
import {
  MAXIMUM_OWNER_WORDS_PER_TURN,
  MAXIMUM_OWNER_WORDS_TOTAL,
  ownerWordsFrom,
  ownerWordsTo,
  recordOwnerTurn,
} from "../src/instruction-capture-owner-turn.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-words-"));
  roots.push(root);
  return root;
}

const start = Date.parse("2026-12-22T07:00:00.000Z");
const at = (minutes: number) => new Date(start + minutes * 60_000);
const directory = ".lervo/state/knowledge/instruction-capture/owner-turns";
const message = (n: number) => `msg_${n.toString(16).padStart(24, "0")}`;

async function said(
  root: string,
  minute: number,
  turn: string,
  addressedAgentId?: string,
): Promise<void> {
  await recordOwnerTurn(root, {
    turn,
    precedingAgentTurn: null,
    messageId: message(minute),
    ...(addressedAgentId === undefined ? {} : { addressedAgentId }),
    now: at(minute),
  });
}

/** ADR-0882: the owner's words read back per agent, for a work call and for an assignment check. */
describe("the owner's words to one agent", () => {
  it("gives only that agent's turns at or before the time, newest first", async () => {
    const root = await repository();
    await said(root, 1, "Yuna, first.", "agt_yuna");
    await said(root, 2, "Juno, only yours.", "agt_juno");
    await said(root, 3, "Yuna, second.", "agt_yuna");
    await said(root, 4, "Yuna, after the time.", "agt_yuna");
    await said(root, 5, "Kept before agents were kept.");
    expect(await ownerWordsTo(root, { agentId: "agt_yuna", through: at(3), now: at(10) })).toEqual({
      turns: [
        { messageId: message(3), saidAt: at(3).toISOString(), words: "Yuna, second.", cut: 0 },
        { messageId: message(1), saidAt: at(1).toISOString(), words: "Yuna, first.", cut: 0 },
      ],
      beyondBound: 0,
      unreadable: 0,
      unaddressed: 0,
    });
    // A turn that names no agent is counted, not given and not taken as none.
    const later = await ownerWordsTo(root, { agentId: "agt_yuna", through: at(9), now: at(10) });
    expect(later).toMatchObject({ unaddressed: 1 });
    expect(later.turns.map(({ words }) => words)).toEqual([
      "Yuna, after the time.",
      "Yuna, second.",
      "Yuna, first.",
    ]);
  });

  it("cuts each turn and the whole reading at their bounds and counts what it leaves", async () => {
    const root = await repository();
    const long = "가".repeat(MAXIMUM_OWNER_WORDS_PER_TURN + 7);
    const turns = Math.ceil(MAXIMUM_OWNER_WORDS_TOTAL / MAXIMUM_OWNER_WORDS_PER_TURN) + 2;
    for (let minute = 1; minute <= turns; minute += 1) await said(root, minute, long, "agt_yuna");
    const reading = await ownerWordsTo(root, {
      agentId: "agt_yuna",
      through: at(turns),
      now: at(turns),
    });
    expect(reading.turns.every(({ cut }) => cut === 7)).toBe(true);
    expect(reading.turns.reduce((sum, { words }) => sum + words.length, 0)).toBe(
      MAXIMUM_OWNER_WORDS_TOTAL,
    );
    expect(reading.turns.length + reading.beyondBound).toBe(turns);
    expect(reading.beyondBound).toBe(2);
  });

  it("cuts between characters, never inside an emoji, at either bound", async () => {
    const root = await repository();
    // The per-turn bound falls between the two halves of the emoji.
    const split = `${"가".repeat(MAXIMUM_OWNER_WORDS_PER_TURN - 1)}🙂 끝`;
    await said(root, 1, split, "agt_yuna");
    const one = await ownerWordsTo(root, { agentId: "agt_yuna", through: at(1), now: at(1) });
    expect(one.turns[0]).toMatchObject({
      words: "가".repeat(MAXIMUM_OWNER_WORDS_PER_TURN - 1),
      cut: split.length - (MAXIMUM_OWNER_WORDS_PER_TURN - 1),
    });
    // Newest first, the later turns leave one unit of the total, which only half of the oldest
    // turn's emoji would fill: none of that turn is given, and it is counted beyond the bound.
    const other = await repository();
    const whole = "가".repeat(MAXIMUM_OWNER_WORDS_PER_TURN);
    const fill = MAXIMUM_OWNER_WORDS_TOTAL / MAXIMUM_OWNER_WORDS_PER_TURN;
    await said(other, 1, "🙂 first", "agt_yuna");
    for (let minute = 2; minute <= fill; minute += 1) await said(other, minute, whole, "agt_yuna");
    await said(other, fill + 1, "가".repeat(MAXIMUM_OWNER_WORDS_PER_TURN - 1), "agt_yuna");
    const reading = await ownerWordsTo(other, {
      agentId: "agt_yuna",
      through: at(fill + 1),
      now: at(fill + 1),
    });
    expect(reading.turns).toHaveLength(fill);
    expect(reading.turns.reduce((sum, { words }) => sum + words.length, 0)).toBe(
      MAXIMUM_OWNER_WORDS_TOTAL - 1,
    );
    expect(reading.beyondBound).toBe(1);
  });

  it("counts a kept file that does not read, and throws where the store cannot be listed", async () => {
    const root = await repository();
    await said(root, 1, "Yuna, first.", "agt_yuna");
    const damaged = `${String(at(2).getTime()).padStart(15, "0")}-${"a".repeat(24)}.json`;
    await writeFile(resolve(root, directory, damaged), "{");
    expect(
      await ownerWordsTo(root, { agentId: "agt_yuna", through: at(9), now: at(9) }),
    ).toMatchObject({ unreadable: 1, turns: [{ words: "Yuna, first." }] });
    const file = await repository();
    await writeFile(resolve(file, ".lervo"), "not a directory");
    await expect(
      ownerWordsTo(file, { agentId: "agt_yuna", through: at(9), now: at(9) }),
    ).rejects.toThrow();
  });

  it("keeps the agent the app's words went to from the capture queue", async () => {
    const root = await repository();
    await enqueueInstructionCapture({
      repositoryRoot: root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn: "Ship it today.",
      precedingAgentTurn: null,
      messageId: message(1),
      addressedAgentId: "agt_yuna",
      now: at(1),
    });
    expect(
      await ownerWordsTo(root, { agentId: "agt_yuna", through: at(2), now: at(2) }),
    ).toMatchObject({ turns: [{ messageId: message(1), words: "Ship it today." }] });
  });

  it("gives none older than seven days", async () => {
    const root = await repository();
    await said(root, 1, "Yuna, first.", "agt_yuna");
    const week = 7 * 24 * 60;
    expect(
      await ownerWordsTo(root, { agentId: "agt_yuna", through: at(week + 2), now: at(week + 2) }),
    ).toMatchObject({ turns: [] });
  });
});

describe("the owner's words a message starts", () => {
  it("gives the message first, then the earlier turns to the same agent", async () => {
    const root = await repository();
    await said(root, 1, "Build the release.", "agt_yuna");
    await said(root, 2, "Juno's own.", "agt_juno");
    await said(root, 3, "Go on.", "agt_yuna");
    await said(root, 4, "Later words.", "agt_yuna");
    const reading = await ownerWordsFrom(root, { messageId: message(3), now: at(9) });
    expect("missing" in reading).toBe(false);
    if ("missing" in reading) return;
    expect(reading.turns.map(({ messageId, words }) => [messageId, words])).toEqual([
      [message(3), "Go on."],
      [message(1), "Build the release."],
    ]);
  });

  it("counts an earlier turn that names no agent, and does not give it", async () => {
    const root = await repository();
    await said(root, 1, "Kept before agents were kept.");
    await said(root, 2, "Go on.", "agt_yuna");
    expect(await ownerWordsFrom(root, { messageId: message(2), now: at(9) })).toMatchObject({
      turns: [{ words: "Go on." }],
      unaddressed: 1,
    });
  });

  it("shows a message that names no agent alone", async () => {
    const root = await repository();
    await said(root, 1, "Earlier.", "agt_yuna");
    await said(root, 2, "Kept before agents were kept.");
    const reading = await ownerWordsFrom(root, { messageId: message(2), now: at(9) });
    expect(reading).toMatchObject({ turns: [{ words: "Kept before agents were kept." }] });
    expect("turns" in reading && reading.turns).toHaveLength(1);
  });

  it("says it is missing when no kept turn has the number, with the files that did not read", async () => {
    const root = await repository();
    await said(root, 1, "Earlier.", "agt_yuna");
    expect(await ownerWordsFrom(root, { messageId: message(7), now: at(9) })).toEqual({
      missing: true,
      unreadable: 0,
    });
  });
});
