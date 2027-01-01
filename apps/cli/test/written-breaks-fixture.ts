// A checkout whose owner rules stand in the store and whose commit was judged to break one of them
// (ADR-0968, ADR-1020), for the tests of what follows: its delivery, its answers, and their review.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import {
  readWrittenRecord,
  updateWrittenRecord,
  writtenBreakState,
} from "@lervo/repository-knowledge-runtime";
import { withSqliteFileLock } from "@lervo/sqlite-connection";
import { afterEach, beforeEach, expect } from "vitest";

import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import { parkedTerminalWorkSettled } from "../src/terminal-parked-work.js";
import { startWrittenCheck } from "../src/written-check.js";
import {
  migrateRulesToStore,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";
import { git, write } from "./knowledge-store-fixture.js";

/** The directories of one test, removed after it. */
const roots: string[] = [];
/** Has `directory` removed after the test. */
export const removedAfterTest = (directory: string): void => void roots.push(directory);
let home = "";

const STATE = ".lervo/state/knowledge";
/** Where the records of written breaks are kept, one file for each checkout, and their lock. */
export const recordsOf = (root: string) => resolve(root, STATE, "written-breaks");
export const recordsLockOf = (root: string) => resolve(root, STATE, "written-breaks.lock");
/** Where each session's checkouts are listed. */
export const listsOf = (root: string) => resolve(root, STATE, "written-sessions");

/**
 * Gives each test its own user state directory. A check that goes on after a hook's answer still
 * writes once its record says it is done, so the directories go only when it has ended.
 */
export function useWrittenBreaksHome(): void {
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  beforeEach(async () => {
    home = await mkdtemp(resolve(tmpdir(), "lervo-written-home-"));
    roots.push(home);
    process.env.LERVO_USER_STATE_DIRECTORY = home;
  });
  afterEach(async () => {
    await parkedTerminalWorkSettled();
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
}

const rule = (letter: string) => `rule_${letter.repeat(24)}`;
/** The rule for `src` that is left to a review. */
export const VALUES = rule("a");
const WORDS = rule("b");
/** The rule for every action. */
export const EVERYWHERE = rule("c");
const text = (title: string, paths?: string) =>
  `---\nlervo:\n  durableInstruction:\n    ruleId: x\n${paths === undefined ? "" : `    scope:\n      paths: [${paths}]\n`}---\n\n# ${title}\n\nDo not embed literals in logic.\n`;

/** A checkout with a rule for `src` left to a review, one judged in words, and one for every action. */
export async function repository(): Promise<string> {
  const root = await storeCommandRepository(roots, text("Unused"));
  git(root, "config", "user.name", "T");
  git(root, "config", "user.email", "t@lervo.invalid");
  await migrateRulesToStore(
    root,
    new Map([
      [VALUES, text("Name values", "src/**")],
      [WORDS, text("Say values", "src/**")],
      [EVERYWHERE, text("Everywhere")],
    ]),
    home,
  );
  const evidence = sha256("the owner's turn");
  for (const [ruleId, ...points] of [
    [VALUES, "--point", "review"],
    [WORDS, "--point", "turn_words=the turn judge at Stop"],
    [EVERYWHERE, "--point", "review"],
  ] as const) {
    const io = storeCommandIo(root);
    const args = ["set", ruleId, ...points, "--evidence", evidence];
    const set = await runKnowledgeRuleEnforcement(args, io.value, async () => true);
    expect(set, io.stderr.join("")).toBe(0);
  }
  return root;
}
export const commit = async (root: string, line: string) => {
  await write(root, "src/a.ts", `${line}\n`);
  git(root, "add", "src");
  git(root, "commit", "--quiet", "-m", "feat: step");
};
export const session = { provider: "claude" as const, providerSessionId: "session-1" };
export const now = new Date("2026-12-25T10:00:00.000Z");
/** The characters a denied call's answer has room for in these tests. */
export const ROOM = 8_500;
/** Names every `wait(500)` a commit wrote and confirms it. */
export const openAsk = async () => ({
  judge: { provider: "claude" as const, model: "sonnet" },
  ask: async ({ stage }: { stage: string }) => ({
    status: "answered" as const,
    value:
      stage === "check"
        ? { schemaVersion: 1, reason: "It is.", verdict: "break" }
        : {
            schemaVersion: 1,
            breaks: [
              {
                rule: 0,
                file: 0,
                quote: "wait(500)",
                ruleWords: "Do not embed literals",
                reason: "500 is a literal.",
              },
            ],
          },
  }),
});
/** For a check that must go on to its end: what it says of having stopped fails the test. */
export const neverStopped = (line: string) => {
  throw new Error(`The check stopped: ${line}`);
};
export const check = (root: string) => {
  const roots = Promise.resolve({ evidenceRoot: root, executionRoot: root });
  return startWrittenCheck(roots, session, openAsk, neverStopped);
};
export const states = async (root: string) =>
  (await readWrittenRecord(root, root))!.breaks.map(writtenBreakState);

/** A checkout whose commit was judged to break the rule. */
export async function broken() {
  const root = await repository();
  expect(await check(root)).toBe("first_look");
  await commit(root, "wait(500);");
  expect(await check(root)).toBe("finished");
  expect(await states(root)).toEqual(["undelivered"]);
  return { root, checkout: { evidenceRoot: root, executionRoot: root } };
}

/** The same, with `count` breaks of that commit in all, each with a reason of a usual length. */
export async function brokenOften(count: number) {
  const { root, checkout } = await broken();
  await updateWrittenRecord(
    root,
    root,
    (current) => {
      const [first] = current!.breaks;
      const breaks = Array.from({ length: count }, (_, index) => ({
        ...first!,
        id: `break-${index}`,
        reason: `Place ${index}: ${"it is a literal. ".repeat(10)}`,
      }));
      return { record: { ...current!, breaks }, result: undefined };
    },
    { waitMs: 1_000 },
  );
  return { root, checkout };
}

/** Runs `use` while another writer holds the breaks' record of the checkout at `root`. */
export async function whileBreaksHeld<T>(root: string, use: () => Promise<T>): Promise<T> {
  // The store alone knows its lock: a write in an empty directory shows which file it takes.
  const empty = await mkdtemp(resolve(tmpdir(), "lervo-written-lock-"));
  removedAfterTest(empty);
  const nothing = () => ({ record: null, result: undefined });
  await updateWrittenRecord(empty, empty, nothing, { waitMs: 1_000 });
  const files = await readdir(empty, { recursive: true });
  const locks = files.filter((name) => name.endsWith(".lock"));
  expect(locks).toHaveLength(1);
  return withSqliteFileLock(resolve(root, locks[0]!), use, { waitMs: 1_000 });
}
