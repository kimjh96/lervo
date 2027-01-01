// What a write of a session's knowledge delivery state does to its file: every hook of a session
// calls it, so a state the file already holds must not replace it (pli_738a01fc).
import { chmod, mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAXIMUM_DELIVERED, sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  emptiedKnowledgeSession,
  knowledgeDeliveryStateDirectory,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { MAXIMUM_MEMORY_GIVEN_BEFORE } from "../src/terminal-knowledge-session-state.js";
import {
  parseKnowledgeSession,
  storedKnowledgeSession,
} from "../src/terminal-stored-knowledge-session.js";

const HOUR_MS = 60 * 60 * 1_000;
const DELIVERED = { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, delivered: { rule_one: "a" } };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-knowledge-session-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const write = (session: TerminalKnowledgeSession) =>
  writeTerminalKnowledgeSession(root, "claude", "session-1", session);
const read = () => readTerminalKnowledgeSession(root, "claude", "session-1");

/** The session's one state file. */
async function stateFile(): Promise<string> {
  const directory = (await knowledgeDeliveryStateDirectory(root, false))!;
  const names = await readdir(directory);
  expect(names).toHaveLength(1);
  return join(directory, names[0]!);
}

it("leaves the file as it is when it already holds the state", async () => {
  await write(DELIVERED);
  const path = await stateFile();
  const before = await stat(path);
  await write(await read());
  const after = await stat(path);
  expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
});

it("replaces the file when anything of the state changed", async () => {
  await write(DELIVERED);
  const { ino } = await stat(await stateFile());
  const changed = { ...DELIVERED, delivered: { rule_one: "b" } };
  await write(changed);
  expect((await stat(await stateFile())).ino).not.toBe(ino);
  expect((await read()).delivered).toEqual(changed.delivered);
});

it("writes an old file again, so a session at work is not pruned as the oldest", async () => {
  await write(DELIVERED);
  const path = await stateFile();
  const old = new Date(Date.now() - HOUR_MS);
  await utimes(path, old, old);
  await write(await read());
  expect((await stat(path)).mtimeMs).toBeGreaterThan(old.getTime());
});

it.each([
  ["cannot be read", 0o000],
  ["others may read", 0o644],
])("replaces a file that %s, though the state is the same", async (_what, mode) => {
  await write(DELIVERED);
  await chmod(await stateFile(), mode);
  await write(DELIVERED);
  expect((await stat(await stateFile())).mode & 0o777).toBe(0o600);
  expect((await read()).delivered).toEqual(DELIVERED.delivered);
});

it("reads back a state whose lists are all full", async () => {
  const beyondEveryBound = MAXIMUM_DELIVERED * 2;
  const hash = sha256("a text");
  const marks = (count: number, kind = "memory") =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `${kind}_${index.toString(16).padStart(24, "0")}`,
        hash,
      ]),
    );
  const held = { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, delivered: marks(MAXIMUM_DELIVERED, "rule") };
  // Emptied more often than is remembered while a command may have written.
  const emptied = [1, 2, 3].reduce<TerminalKnowledgeSession>(
    (session, hour) => ({
      ...emptiedKnowledgeSession(session, new Date(Date.UTC(2026, 11, 31, hour))),
      delivered: held.delivered,
    }),
    { ...held, unprovenWrites: { since: "2026-12-31T00:00:00.000Z" } },
  );
  const paths = Array.from(
    { length: beyondEveryBound },
    (_, index) => `${"folder/".repeat(12)}${index}.ts`,
  );
  // Reading a stored state cuts each list to its bound; the marks are cut where they are chosen.
  const full = parseKnowledgeSession(
    storedKnowledgeSession({
      ...emptied,
      memoryGivenBefore: marks(beyondEveryBound),
      memoryShown: marks(MAXIMUM_MEMORY_GIVEN_BEFORE),
      redelivered: Object.fromEntries(
        Object.keys(marks(beyondEveryBound)).map((id) => [`${id}@${hash}`, 1] as const),
      ),
      launchRules: { launchId: "launch", rules: marks(MAXIMUM_MEMORY_GIVEN_BEFORE) },
      writtenPaths: paths,
      lastWrittenPaths: paths,
      governingToldPaths: paths,
      rulesLeftOut: Object.keys(marks(beyondEveryBound)),
    }),
  );
  expect(full.heldBefore?.map(({ rules }) => Object.keys(rules).length)).toEqual([
    MAXIMUM_DELIVERED,
    MAXIMUM_DELIVERED,
  ]);
  await write(full);
  expect(await read()).toEqual(full);
});
