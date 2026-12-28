import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { enqueueInstructionCapture } from "../src/instruction-capture-queue.js";
import {
  MAXIMUM_EARLIER_OWNER_TURN_BYTES,
  MAXIMUM_OWNER_WORDS_PER_TURN,
  MAXIMUM_OWNER_WORDS_TOTAL,
  ownerTurnsBefore,
  ownerWordsFrom,
  ownerWordsNumbered,
  ownerWordsTo,
} from "../src/instruction-capture-owner-conversation.js";
import { recordOwnerTurn } from "../src/instruction-capture-owner-turn.js";
import { OwnerTurnsKept } from "../src/instruction-capture-owner-turns-kept.js";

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
  keptMinute = minute,
): Promise<void> {
  await recordOwnerTurn(root, {
    turn,
    precedingAgentTurn: null,
    messageId: message(minute),
    ...(addressedAgentId === undefined ? {} : { addressedAgentId }),
    saidAt: at(minute),
    now: at(keptMinute),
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

  it("gives every wanted message by its number, newest first, whoever it was to and however many", async () => {
    const root = await repository();
    const long = "가".repeat(MAXIMUM_OWNER_WORDS_PER_TURN + 7);
    const turns = Math.ceil(MAXIMUM_OWNER_WORDS_TOTAL / MAXIMUM_OWNER_WORDS_PER_TURN) + 2;
    await said(root, 1, "Kept before agents were kept.");
    for (let minute = 2; minute <= turns; minute += 1) await said(root, minute, long, "agt_yuna");
    await said(root, turns + 1, "Not wanted.", "agt_yuna");
    const reading = await ownerWordsNumbered(root, {
      isWanted: (id) => id !== message(turns + 1),
      now: at(turns + 1),
    });
    expect(reading.unreadable).toBe(0);
    expect(reading.turns.map(({ messageId }) => messageId)).toEqual(
      Array.from({ length: turns }, (_, index) => message(turns - index)),
    );
    expect(reading.turns[0]).toMatchObject({ cut: 7, saidAt: at(turns).toISOString() });
    expect(reading.turns.at(-1)).toMatchObject({ words: "Kept before agents were kept.", cut: 0 });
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

/** A late report keeps a message after ones the owner said later; every reader goes by the saying. */
describe("a message reported late", () => {
  const reportedLate = async () => {
    const root = await repository();
    await said(root, 1, "About page A.", "agt_yuna");
    await said(root, 3, "The rule.", "agt_yuna", 10);
    await said(root, 5, "About page B, said after.", "agt_yuna");
    await said(root, 2, "Page A again.", "agt_yuna", 11);
    return root;
  };

  it("has only what was said before it as earlier messages, in the order they were said", async () => {
    const root = await reportedLate();
    const before = async (minute: number) =>
      (await ownerTurnsBefore(root, { messageIds: [message(minute)], now: at(60) })).map(
        ({ ownerTurn }) => ownerTurn,
      );
    expect(await before(3)).toEqual(["About page A.", "Page A again."]);
    expect(await before(5)).toEqual(["About page A.", "Page A again.", "The rule."]);
  });

  it("is read in its place among the words a work call shows", async () => {
    const root = await reportedLate();
    const from = await ownerWordsFrom(root, { messageId: message(3), now: at(60) });
    expect("turns" in from && from.turns.map(({ words }) => words)).toEqual([
      "The rule.",
      "Page A again.",
      "About page A.",
    ]);
    const to = await ownerWordsTo(root, { agentId: "agt_yuna", through: at(60), now: at(60) });
    expect(to.turns.map(({ words }) => words)).toEqual([
      "About page B, said after.",
      "The rule.",
      "Page A again.",
      "About page A.",
    ]);
  });

  it("counts a turn whose time does not read as unread, never placing it at a guess", async () => {
    const root = await repository();
    await said(root, 1, "About page A.", "agt_yuna");
    await said(root, 2, "Kept with a broken time.", "agt_yuna");
    const [file] = (await readdir(resolve(root, directory))).filter((name) =>
      name.startsWith(String(at(2).getTime()).padStart(15, "0")),
    );
    const path = resolve(root, directory, file!);
    const kept = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...kept, recordedAt: "yesterday" }));
    expect(
      await ownerWordsTo(root, { agentId: "agt_yuna", through: at(9), now: at(10) }),
    ).toMatchObject({ unreadable: 1, turns: [{ words: "About page A." }] });
  });
});

/** ADR-0953: what a rule's words were said after, for its writer and its check. */
describe("what the owner said before a message", () => {
  const words = async (root: string, minutes: number[], now = at(60)) =>
    (await ownerTurnsBefore(root, { messageIds: minutes.map(message), now })).map(
      ({ ownerTurn }) => ownerTurn,
    );

  it("gives the four nearest messages to the same agent, oldest first, and nothing said since", async () => {
    const root = await repository();
    for (let n = 1; n <= 6; n += 1) await said(root, n, `Yuna ${n}`, "agt_yuna");
    await said(root, 7, "Juno, another matter.", "agt_juno");
    await said(root, 8, "The rule.", "agt_yuna");
    await said(root, 9, "Said since.", "agt_yuna");
    expect(await words(root, [8])).toEqual(["Yuna 3", "Yuna 4", "Yuna 5", "Yuna 6"]);
  });

  it("shares the bound between several messages, nearest first, without giving the messages themselves", async () => {
    const root = await repository();
    for (let n = 1; n <= 4; n += 1) await said(root, n, `Yuna ${n}`, "agt_yuna");
    await said(root, 5, "First words.", "agt_yuna");
    for (let n = 6; n <= 9; n += 1) await said(root, n, `Juno ${n}`, "agt_juno");
    await said(root, 10, "Second words.", "agt_juno");
    expect(await words(root, [5, 10])).toEqual(["Yuna 3", "Yuna 4", "Juno 8", "Juno 9"]);
    // A message named itself is no earlier message of a later one in its conversation.
    expect(await words(root, [4, 5])).toEqual(["Yuna 1", "Yuna 2", "Yuna 3"]);
  });

  it("gives none when the conversation is unknown or the message is no longer kept", async () => {
    const root = await repository();
    await said(root, 1, "To no known agent.");
    await said(root, 2, "Yuna, first.", "agt_yuna");
    await said(root, 3, "The rule, to no known agent.");
    await said(root, 4, "The rule.", "agt_yuna");
    expect(await words(root, [3])).toEqual([]);
    expect(await words(root, [50])).toEqual([]);
    expect(await ownerTurnsBefore(root, { messageIds: [null], now: at(60) })).toEqual([]);
    expect(await words(root, [4], at(2 + 7 * 24 * 60))).toEqual(["Yuna, first."]);
    expect(await words(root, [4], at(3 + 7 * 24 * 60))).toEqual([]);
  });

  it("keeps the end of a long message and of the reply it answered", async () => {
    const root = await repository();
    const long = (end: string) => `${"가".repeat(2_000)}${end}`;
    await recordOwnerTurn(root, {
      turn: long("the question"),
      precedingAgentTurn: long("the reply"),
      messageId: message(1),
      addressedAgentId: "agt_yuna",
      now: at(1),
    });
    await said(root, 2, "The rule.", "agt_yuna");
    const [earlier] = await ownerTurnsBefore(root, { messageIds: [message(2)], now: at(3) });
    for (const [text, end] of [
      [earlier!.ownerTurn, "the question"],
      [earlier!.precedingAgentTurn!, "the reply"],
    ] as const) {
      expect(text.endsWith(end)).toBe(true);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAXIMUM_EARLIER_OWNER_TURN_BYTES);
      expect(text).not.toContain("\uFFFD");
    }
  });
});

/** pli_8dca1c5b: a work look asks for the words of every waiting call, over the same kept files. */
describe("the owner's words asked for again by one process", () => {
  const wordsOf = async (root: string, n: number, kept: OwnerTurnsKept, now = at(10)) => {
    const read = await ownerWordsFrom(root, { messageId: message(n), now }, kept);
    return "missing" in read ? read : read.turns.map(({ words }) => words);
  };
  const fileOf = async (root: string, words: string): Promise<string> => {
    for (const name of await readdir(resolve(root, directory))) {
      const path = resolve(root, directory, name);
      if ((await readFile(path, "utf8")).includes(words)) return path;
    }
    throw new Error(`no kept file says ${words}`);
  };

  it("reads a kept file once, and only the files that came since", async () => {
    const root = await repository();
    await said(root, 1, "First.", "agt_yuna");
    const kept = new OwnerTurnsKept();
    expect(await wordsOf(root, 1, kept)).toEqual(["First."]);
    // Were the file read again, it could not be opened and the reading would fail.
    await chmod(await fileOf(root, "First."), 0o000);
    await said(root, 2, "Second.", "agt_yuna");
    expect(await wordsOf(root, 2, kept)).toEqual(["Second.", "First."]);
    await expect(wordsOf(root, 2, new OwnerTurnsKept())).rejects.toThrow();
  });

  it("gives no words whose file is gone or past its seven days, and keeps roots apart", async () => {
    const [root, other] = [await repository(), await repository()];
    await said(root, 1, "First.", "agt_yuna");
    await said(root, 2, "Second.", "agt_yuna");
    const kept = new OwnerTurnsKept();
    expect(await wordsOf(root, 2, kept)).toEqual(["Second.", "First."]);
    expect(await wordsOf(other, 2, kept)).toEqual({ missing: true, unreadable: 0 });
    // Another repository's reading drops nothing of this one: neither file could be opened again.
    const [first, second] = [await fileOf(root, "First."), await fileOf(root, "Second.")];
    for (const path of [first, second]) await chmod(path, 0o000);
    expect(await wordsOf(root, 2, kept)).toEqual(["Second.", "First."]);
    await rm(first);
    expect(await wordsOf(root, 2, kept)).toEqual(["Second."]);
    const week = 7 * 24 * 60;
    expect(await wordsOf(root, 2, kept, at(week + 3))).toEqual({ missing: true, unreadable: 0 });
  });

  it("forgets the words of a removed file at the next reading of its repository", async () => {
    const root = await repository();
    await said(root, 1, "First.", "agt_yuna");
    await said(root, 2, "Second.", "agt_yuna");
    const kept = new OwnerTurnsKept();
    await wordsOf(root, 2, kept);
    const path = await fileOf(root, "First.");
    const whole = await readFile(path, "utf8");
    await rm(path);
    expect(await wordsOf(root, 2, kept)).toEqual(["Second."]);
    // The name comes back with a file that cannot be opened: words still kept would be given.
    await writeFile(path, whole, { mode: 0o000 });
    await expect(wordsOf(root, 2, kept)).rejects.toThrow();
  });

  it("reads again a file that did not read, and one whose read failed", async () => {
    const root = await repository();
    await said(root, 1, "First.", "agt_yuna");
    const path = await fileOf(root, "First.");
    const whole = await readFile(path, "utf8");
    const kept = new OwnerTurnsKept();
    await writeFile(path, "{}");
    expect(await wordsOf(root, 1, kept)).toEqual({ missing: true, unreadable: 1 });
    await writeFile(path, whole);
    await chmod(path, 0o000);
    await expect(wordsOf(root, 1, kept)).rejects.toThrow();
    await chmod(path, 0o600);
    expect(await wordsOf(root, 1, kept)).toEqual(["First."]);
  });
});
