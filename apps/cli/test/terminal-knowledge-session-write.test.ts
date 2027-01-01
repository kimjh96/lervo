// What a write of a session's knowledge delivery state does to its row: every hook of a session
// calls it, so a state the row already holds is not written again (pli_738a01fc, ADR-1217).
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAXIMUM_DELIVERED, sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  emptiedKnowledgeSession,
  knowledgeDeliveryStateDirectory,
  knowledgeSessionKey,
  knowledgeSubagentKey,
  mergeTerminalKnowledgeSession,
  readTerminalKnowledgeSession,
  subagentKnowledgeKeys,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { MAXIMUM_MEMORY_GIVEN_BEFORE } from "../src/terminal-knowledge-session-state.js";
import {
  parseKnowledgeSession,
  storedKnowledgeSession,
} from "../src/terminal-stored-knowledge-session.js";
import { SESSION_RECORDS, sessionRows, setSessionContent } from "./session-record-fixture.js";

const HOUR_MS = 60 * 60 * 1_000;
const DELIVERED = { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, delivered: { rule_one: "a" } };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-knowledge-session-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const NOW = new Date("2026-12-31T09:00:00.000Z");
const write = (session: TerminalKnowledgeSession, now = NOW) =>
  writeTerminalKnowledgeSession(root, "claude", "session-1", session, now);
const read = () => readTerminalKnowledgeSession(root, "claude", "session-1");

const rows = () => sessionRows(root, SESSION_RECORDS.deliveryStates);
const later = (ms: number) => new Date(NOW.getTime() + ms);

/** Puts a session's state where a release before ADR-1217 kept it. */
async function earlierFile(content: string, subagent?: string): Promise<string> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  const key = knowledgeSessionKey("claude", "session-1");
  const name = subagent === undefined ? key : `${key}-${knowledgeSubagentKey(subagent)}`;
  const path = join(directory, `${name}.json`);
  await writeFile(path, content);
  return path;
}

it("leaves the row as it is when it already holds the state", async () => {
  await write(DELIVERED);
  const before = rows();
  await write(await read(), later(HOUR_MS - 1));
  expect(rows()).toEqual(before);
});

it("writes the row when anything of the state changed", async () => {
  await write(DELIVERED);
  const changed = { ...DELIVERED, delivered: { rule_one: "b" } };
  await write(changed, later(1));
  expect(rows()).toMatchObject([{ changed_at: later(1).getTime() }]);
  expect((await read()).delivered).toEqual(changed.delivered);
});

it("writes an old row again, so a session at work is not pruned as the oldest", async () => {
  await write(DELIVERED);
  await write(await read(), later(HOUR_MS));
  expect(rows()).toMatchObject([{ changed_at: later(HOUR_MS).getTime() }]);
});

it("makes a database that others may read its owner's alone", async () => {
  await write(DELIVERED);
  const path = join(root, SESSION_RECORDS.deliveryStates);
  await chmod(path, 0o644);
  await write({ ...DELIVERED, delivered: { rule_one: "b" } });
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});

it("reads a state that does not parse as one that received nothing", async () => {
  await write(DELIVERED);
  setSessionContent(root, SESSION_RECORDS.deliveryStates, "{ not a state");
  expect(await read()).toEqual(EMPTY_TERMINAL_KNOWLEDGE_SESSION);
});

it("starts again from nothing when the database is damaged, and keeps the damaged one aside", async () => {
  await write(DELIVERED);
  const path = join(root, SESSION_RECORDS.deliveryStates);
  for (const suffix of ["-wal", "-shm"]) await rm(`${path}${suffix}`, { force: true });
  await writeFile(path, "no database, and longer than the header of one is: ".repeat(4));
  expect(await read()).toEqual(EMPTY_TERMINAL_KNOWLEDGE_SESSION);
  await write(DELIVERED);
  expect((await read()).delivered).toEqual(DELIVERED.delivered);
  expect(existsSync(`${path}.unusable`)).toBe(true);
});

it("says that it cannot read, where no database can be opened", async () => {
  await write(DELIVERED);
  const path = join(root, SESSION_RECORDS.deliveryStates);
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${path}${suffix}`, { force: true });
  await mkdir(path);
  await expect(read()).rejects.toThrow();
});

it("takes over the file an earlier release kept, with what was delivered", async () => {
  const state = { ...DELIVERED, writtenPaths: ["a.ts"] };
  const path = await earlierFile(storedKnowledgeSession(state));
  expect(await read()).toEqual(state);
  const changes = {
    before: state,
    after: { ...state, delivered: { ...state.delivered, rule_two: "b" } },
  };
  await mergeTerminalKnowledgeSession(root, "claude", "session-1", changes, NOW);
  expect(existsSync(path)).toBe(false);
  expect(await read()).toMatchObject({
    delivered: { rule_one: "a", rule_two: "b" },
    writtenPaths: ["a.ts"],
  });
});

it("brings every rule again when a file stands beside the row, and loses nothing else", async () => {
  await write({ ...DELIVERED, writtenPaths: ["a.ts"] });
  const other = { ...DELIVERED, delivered: { rule_two: "b" }, writtenPaths: ["b.ts"] };
  const path = await earlierFile(storedKnowledgeSession(other));
  const joined = await read();
  expect(joined.delivered).toEqual({});
  expect([...joined.writtenPaths!].sort()).toEqual(["a.ts", "b.ts"]);
  await write(joined);
  expect(existsSync(path)).toBe(false);
  expect(await read()).toEqual(joined);
});

it("names a subagent whose state is a row, a file, or both, once", async () => {
  const keys = ["row", "file", "both"].map(knowledgeSubagentKey);
  for (const key of [keys[0]!, keys[2]!])
    await writeTerminalKnowledgeSession(root, "claude", "session-1", DELIVERED, NOW, key);
  for (const name of ["file", "both"]) await earlierFile(storedKnowledgeSession(DELIVERED), name);
  expect((await subagentKnowledgeKeys(root, "claude", "session-1")).sort()).toEqual(keys.sort());
  expect(await subagentKnowledgeKeys(root, "claude", "session-2")).toEqual([]);
});

it("keeps at most its bound of sessions, and no session's state for a subagent's", async () => {
  const states = 256;
  await write(DELIVERED);
  for (let index = 1; index <= states; index += 1)
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "session-1",
      DELIVERED,
      later(index),
      knowledgeSubagentKey(`sub-${index}`),
    );
  const kept = rows();
  expect(kept.filter(({ kind }) => kind === "session")).toHaveLength(1);
  expect(kept).toHaveLength(1 + states);
  const { length } = kept;
  await writeTerminalKnowledgeSession(
    root,
    "claude",
    "session-1",
    DELIVERED,
    later(length),
    knowledgeSubagentKey("sub-last"),
  );
  const left = rows().filter(({ kind }) => kind === "subagent");
  expect(left).toHaveLength(192);
  expect(Math.min(...left.map(({ changed_at }) => changed_at))).toBe(later(length - 191).getTime());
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
