// What a write of a session's knowledge delivery state does to its file: every hook of a session
// calls it, so a state the file already holds must not replace it (pli_738a01fc).
import { chmod, mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  knowledgeDeliveryStateDirectory,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";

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
  const hash = `sha256:${"a".repeat(64)}`;
  const marks = (count: number, suffix = "") =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `memory_${String(index).padStart(24, "0")}${suffix}`,
        hash,
      ]),
    );
  const paths = (count: number) =>
    Array.from({ length: count }, (_, index) => `${"folder/".repeat(12)}${index}.ts`);
  const full: TerminalKnowledgeSession = {
    ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    delivered: marks(1_024),
    memoryGivenBefore: marks(128),
    memoryShown: marks(64),
    redelivered: Object.fromEntries(
      Object.keys(marks(256, `@${hash}`)).map((key) => [key, 3] as const),
    ),
    launchRules: { launchId: "launch", rules: marks(128) },
    writtenPaths: paths(64),
    lastWrittenPaths: paths(64),
    governingToldPaths: paths(128),
  };
  await write(full);
  expect(await read()).toEqual(full);
});
