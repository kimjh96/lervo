import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  closeTerminalTurn,
  expiredOpenTerminalTurns,
  removeOpenTerminalTurn,
  openTerminalTurn,
  markTurnStopped,
  singleOpenTerminalTurn,
  turnBeganAt,
  type OpenTerminalTurn,
} from "../src/terminal-open-turns.js";
import { carriedTurnStart, openTurnJudgmentOffset } from "../src/terminal-turn-start.js";
import { recordStoppedTurn, turnHasStopped } from "../src/terminal-stopped-turns.js";

type ReadCarried = [Parameters<typeof carriedTurnStart>[1], Parameters<typeof carriedTurnStart>[2]];

const roots: string[] = [];
const now = new Date("2026-10-31T10:00:00.000Z");
const marker = (digit: string, openedAt = now.toISOString()): OpenTerminalTurn => ({
  provider: "claude",
  providerSessionDigest: `sha256:${digit.repeat(64)}`,
  providerTurnDigest: null,
  contextEventId: `evt_${digit.repeat(24)}`,
  openedAt,
});
async function root() {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-open-turn-"));
  roots.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

it("binds only one open turn and removes only the closing marker", async () => {
  const path = await root();
  expect(await singleOpenTerminalTurn(path, now)).toBeNull();
  await openTerminalTurn(path, marker("a"));
  expect(await singleOpenTerminalTurn(path, now)).toEqual(marker("a"));
  await openTerminalTurn(path, marker("b"));
  expect(await singleOpenTerminalTurn(path, now)).toBeNull();
  await closeTerminalTurn(path, marker("a").providerSessionDigest, marker("a").contextEventId, now);
  expect(await singleOpenTerminalTurn(path, now)).toEqual(marker("b"));
  const directory = resolve(path, ".lervo/state/terminal-integration/open-turns");
  expect(await readdir(directory)).toEqual([`ses_${"b".repeat(64)}.json`]);
  expect(
    JSON.parse(await readFile(resolve(directory, `ses_${"b".repeat(64)}.json`), "utf8")),
  ).toEqual(marker("b"));
});

it("replaces an interrupted turn's marker when the same session opens a new turn", async () => {
  const path = await root();
  await openTerminalTurn(path, marker("a"));
  const next = { ...marker("a"), contextEventId: `evt_${"c".repeat(24)}` };
  await openTerminalTurn(path, next);
  expect(await singleOpenTerminalTurn(path, now)).toEqual(next);
  expect(await readdir(resolve(path, ".lervo/state/terminal-integration/open-turns"))).toEqual([
    `ses_${"a".repeat(64)}.json`,
  ]);
});

it("hides markers older than six hours until their expiry is recorded, and retains the exact boundary", async () => {
  const path = await root();
  const stale = marker("a", new Date(now.getTime() - 6 * 60 * 60 * 1000 - 1).toISOString());
  await openTerminalTurn(path, stale);
  await openTerminalTurn(path, marker("b"));
  expect(await singleOpenTerminalTurn(path, now)).toEqual(marker("b"));
  // ADR-0669: the expired marker waits for the sweep that records it, which removes it.
  expect(await expiredOpenTerminalTurns(path, now)).toEqual([stale]);
  await removeOpenTerminalTurn(path, stale.providerSessionDigest, stale.contextEventId, now);
  expect(await readdir(resolve(path, ".lervo/state/terminal-integration/open-turns"))).toEqual([
    `ses_${"b".repeat(64)}.json`,
  ]);
  // A marker past its 24-hour retention is deleted by any read.
  const forgotten = marker("d", new Date(now.getTime() - 24 * 60 * 60 * 1000 - 1).toISOString());
  await openTerminalTurn(path, forgotten);
  expect(await expiredOpenTerminalTurns(path, now)).toEqual([]);
  expect(await readdir(resolve(path, ".lervo/state/terminal-integration/open-turns"))).toEqual([
    `ses_${"b".repeat(64)}.json`,
  ]);
  await closeTerminalTurn(path, marker("b").providerSessionDigest, marker("b").contextEventId, now);
  const exact = marker("c", new Date(now.getTime() - 6 * 60 * 60 * 1000).toISOString());
  await openTerminalTurn(path, exact);
  expect(await singleOpenTerminalTurn(path, now)).toEqual(exact);
});

it("treats unreadable, malformed and symlinked marker storage as no binding", async () => {
  const path = await root();
  await openTerminalTurn(path, marker("a"));
  const directory = resolve(path, ".lervo/state/terminal-integration/open-turns");
  await writeFile(resolve(directory, `ses_${"b".repeat(64)}.json`), "malformed");
  expect(await singleOpenTerminalTurn(path, now)).toBeNull();
  await rm(directory, { recursive: true });
  await writeFile(directory, "unreadable directory");
  expect(await singleOpenTerminalTurn(path, now)).toBeNull();
  await rm(directory);
  const outside = await root();
  await symlink(outside, directory);
  await openTerminalTurn(path, marker("a"));
  expect(await singleOpenTerminalTurn(path, now)).toBeNull();
  expect(await readdir(outside)).toEqual([]);
});

it("keeps the session marker when a stale Stop closes an older context", async () => {
  const path = await root();
  const next = { ...marker("a"), contextEventId: `evt_${"c".repeat(24)}` };
  await openTerminalTurn(path, marker("a"));
  await openTerminalTurn(path, next);
  await closeTerminalTurn(path, marker("a").providerSessionDigest, marker("a").contextEventId, now);
  expect(await singleOpenTerminalTurn(path, now)).toEqual(next);
});

it("keeps an unclosed turn's start for the judgment of the prompt that replaces it", async () => {
  const at = (offset: number, inode = "7") => ({
    path: "/tmp/session.jsonl",
    offset,
    device: "1",
    inode,
    prefixBytes: Math.min(offset, 4096),
    prefixDigest: `sha256:${"d".repeat(64)}`,
  });
  const turnStart = (...input: [...ReadCarried, boolean, string | null]) =>
    carriedTurnStart("claude", ...input, 0);
  const carried = async (...input: ReadCarried) =>
    (await turnStart(...input, false, null)).judgeFrom;
  const open = { ...marker("a"), transcript: at(100) };
  expect(await carried(open, at(900))).toEqual(at(100));
  // A chain of queued prompts keeps the first start.
  expect(await carried({ ...open, transcript: at(900), judgeFrom: at(100) }, at(1500))).toEqual(
    at(100),
  );
  // No earlier open turn, another file, a shorter file, or no position starts at the prompt.
  expect(await carried(null, at(900))).toBeUndefined();
  expect(await carried(open, at(900, "8"))).toBeUndefined();
  expect(await carried(open, at(50))).toBeUndefined();
  expect(await carried(open, null)).toBeUndefined();
  expect(await carried({ ...open, transcript: null }, at(900))).toBeUndefined();
  // A first turn opened before its transcript existed started at offset 0 of that file.
  const first = { ...marker("a"), transcript: null, transcriptAbsent: "/tmp/session.jsonl" };
  expect(await carried(first, at(5000))).toEqual({
    ...at(5000),
    offset: 0,
    prefixBytes: 0,
    prefixDigest: `sha256:${createHash("sha256").update("").digest("hex")}`,
  });
  // Another path, or no transcript yet, keeps no start.
  expect(
    await carried({ ...first, transcriptAbsent: "/tmp/other.jsonl" }, at(5000)),
  ).toBeUndefined();
  expect(await carried(first, null)).toBeUndefined();
  // The time the first of them opened goes with that start, and never without it.
  const opened = open.openedAt;
  expect(await turnStart(open, at(900), false, null)).toEqual({
    judgeFrom: at(100),
    turnOpenedAt: opened,
  });
  const queued = { ...open, openedAt: "2030-01-01T00:00:00.000Z", turnOpenedAt: opened };
  expect((await turnStart(queued, at(900), false, null)).turnOpenedAt).toBe(opened);
  expect(await turnStart(open, null, false, null)).toEqual({});
  // A turn whose Stop came is over, even when its marker stayed.
  expect(await turnStart(open, at(900), true, null)).toEqual({ judgeFrom: at(100) });
  // One its first Stop held goes on, whether or not that Stop removed its marker yet (pli_eaab4a96).
  expect(await turnStart(null, at(900), false, opened)).toEqual({ turnOpenedAt: opened });
  // That Stop read the words before this prompt, so they are not read again.
  expect(await turnStart(open, at(900), true, opened)).toEqual({ turnOpenedAt: opened });
  // The marker keeps it, and a marker whose start is malformed binds nothing.
  const path = await root();
  await openTerminalTurn(path, { ...open, transcript: at(900), judgeFrom: at(100) });
  expect(await singleOpenTerminalTurn(path, now)).toMatchObject({ judgeFrom: at(100) });
  await openTerminalTurn(path, { ...marker("b"), judgeFrom: { ...at(100), offset: -1 } });
  expect(await singleOpenTerminalTurn(path, now)).toMatchObject({ judgeFrom: at(100) });
});

it("keeps the knowledge store's sequence at the prompt, and binds no marker whose sequence is malformed", async () => {
  const path = await root();
  await openTerminalTurn(path, { ...marker("a"), knowledgeSeqAtPrompt: 0 });
  expect(await singleOpenTerminalTurn(path, now)).toMatchObject({ knowledgeSeqAtPrompt: 0 });
  for (const knowledgeSeqAtPrompt of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await openTerminalTurn(path, { ...marker("a"), knowledgeSeqAtPrompt });
    expect(await singleOpenTerminalTurn(path, now)).toMatchObject({ knowledgeSeqAtPrompt: 0 });
  }
});

it("keeps the knowledge store's digest of the session, and binds no marker whose digest is malformed", async () => {
  const path = await root();
  const knowledgeSessionDigest = `sha256:${"e".repeat(64)}`;
  await openTerminalTurn(path, { ...marker("a"), knowledgeSessionDigest });
  expect(await singleOpenTerminalTurn(path, now)).toMatchObject({ knowledgeSessionDigest });
  await openTerminalTurn(path, { ...marker("a"), knowledgeSessionDigest: "session-1" });
  expect(await singleOpenTerminalTurn(path, now)).toMatchObject({ knowledgeSessionDigest });
});

it("starts a turn's judgment where its marker says, or at a first prompt's absent transcript", () => {
  const at = (offset: number) => ({
    path: "/tmp/session.jsonl",
    offset,
    device: "1",
    inode: "7",
    prefixBytes: Math.min(offset, 4096),
    prefixDigest: `sha256:${"d".repeat(64)}`,
  });
  const path = "/tmp/session.jsonl";
  const judgedFrom = (open: Parameters<typeof openTurnJudgmentOffset>[0], at?: string) =>
    openTurnJudgmentOffset(open, at, 0);
  expect(judgedFrom({ ...marker("a"), transcript: at(900) }, path)).toBe(900);
  expect(judgedFrom({ ...marker("a"), transcript: at(900), judgeFrom: at(100) }, path)).toBe(100);
  const first = { ...marker("a"), transcript: null, transcriptAbsent: path };
  expect(judgedFrom(first, path)).toBe(0);
  // A transcript that begins with a copy of another session's lines starts after them, and one that
  // cannot say where gives no start.
  expect(openTurnJudgmentOffset(first, path, 640)).toBe(640);
  expect(openTurnJudgmentOffset(first, path, null)).toBeUndefined();
  // Another transcript, none named, or no marker gives no start.
  expect(judgedFrom(first, "/tmp/other.jsonl")).toBeUndefined();
  expect(judgedFrom(first, undefined)).toBeUndefined();
  expect(judgedFrom({ ...marker("a"), transcript: null }, path)).toBeUndefined();
  expect(judgedFrom(null, path)).toBeUndefined();
});

it("says when the turn began only from the marker of its own prompt", async () => {
  const path = await root();
  const own = { contextEventId: marker("a").contextEventId, preparedAt: now.toISOString() };
  const digest = marker("a").providerSessionDigest;
  expect(await turnBeganAt(path, digest, own)).toBe(own.preparedAt);
  const openedAt = new Date().toISOString();
  const began = new Date(Date.now() - 60_000).toISOString();
  await openTerminalTurn(path, { ...marker("a"), openedAt, turnOpenedAt: began });
  expect(await turnBeganAt(path, digest, own)).toBe(began);
  const other = { ...own, contextEventId: `evt_${"c".repeat(24)}` };
  expect(await turnBeganAt(path, digest, other)).toBe(own.preparedAt);
});

it("marks as stopped only the turn that was open when its Stop came", async () => {
  const path = await root();
  const a = marker("a", new Date(Date.now() - 2000).toISOString());
  const b = {
    ...a,
    contextEventId: marker("b").contextEventId,
    openedAt: new Date().toISOString(),
  };
  const stoppedAt = new Date(Date.now() - 1000).toISOString();
  await markTurnStopped(path, a.providerSessionDigest, stoppedAt);
  expect(await turnHasStopped(path, a.contextEventId)).toBe(false);
  await openTerminalTurn(path, a);
  await markTurnStopped(path, a.providerSessionDigest, stoppedAt);
  expect(await turnHasStopped(path, a.contextEventId)).toBe(true);
  // The marker itself is as its prompt wrote it.
  expect(await singleOpenTerminalTurn(path)).toEqual(a);
  // The next prompt's marker is there before the mark of the Stop that came first.
  await openTerminalTurn(path, b);
  await markTurnStopped(path, a.providerSessionDigest, stoppedAt);
  expect(await turnHasStopped(path, b.contextEventId)).toBe(false);
  // The mark goes with its turn's marker.
  await markTurnStopped(path, b.providerSessionDigest, new Date().toISOString());
  await closeTerminalTurn(path, b.providerSessionDigest, b.contextEventId);
  expect(await turnHasStopped(path, b.contextEventId)).toBe(false);
});

it("keeps the next prompt's marker whichever way a Stop's mark overlaps it", async () => {
  const path = await root();
  const a = marker("a", new Date(Date.now() - 2000).toISOString());
  const b = {
    ...a,
    contextEventId: marker("b").contextEventId,
    openedAt: new Date().toISOString(),
  };
  const stoppedAt = new Date(Date.now() - 1000).toISOString();
  for (let round = 0; round < 60; round += 1) {
    await openTerminalTurn(path, a);
    const mark = () => markTurnStopped(path, a.providerSessionDigest, stoppedAt);
    const wait = new Promise((done) => setTimeout(done, (round % 6) / 2));
    await Promise.all([mark(), wait.then(() => openTerminalTurn(path, b))]);
    expect(await singleOpenTerminalTurn(path)).toEqual(b);
    expect(await turnHasStopped(path, b.contextEventId)).toBe(false);
  }
});

it("drops a mark no marker's end removed, a day later", async () => {
  const path = await root();
  const [old, fresh] = [marker("a").contextEventId, marker("b").contextEventId];
  await recordStoppedTurn(path, old);
  const file = resolve(path, ".lervo/state/terminal-integration/stopped-turns", old);
  const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(file, past, past);
  await recordStoppedTurn(path, fresh);
  expect(await turnHasStopped(path, old)).toBe(false);
  expect(await turnHasStopped(path, fresh)).toBe(true);
});

it("records every Stop though others remove the same old marks beside it", async () => {
  const path = await root();
  const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const id = (round: number, digit: number) => `evt_${`${round}x${digit}`.padStart(24, "0")}`;
  await recordStoppedTurn(path, id(0, 0));
  const directory = resolve(path, ".lervo/state/terminal-integration/stopped-turns");
  for (let round = 1; round <= 12; round += 1) {
    for (let old = 10; old < 30; old += 1) {
      await writeFile(resolve(directory, id(round, old)), "");
      await utimes(resolve(directory, id(round, old)), past, past);
    }
    const stops = [1, 2, 3, 4].map((stop) => id(round, stop));
    await Promise.all(stops.map((stop) => recordStoppedTurn(path, stop)));
    for (const stop of stops) expect(await turnHasStopped(path, stop)).toBe(true);
  }
  expect((await readdir(directory)).length).toBe(1 + 12 * 4);
});

it("says when a mark cannot be written or read, and takes neither for an answer", async () => {
  const path = await root();
  const open = marker("a", new Date(Date.now() - 1000).toISOString());
  await openTerminalTurn(path, open);
  await symlink(tmpdir(), resolve(path, ".lervo/state/terminal-integration/stopped-turns"));
  const stopped = markTurnStopped(path, open.providerSessionDigest, new Date().toISOString());
  await expect(stopped).rejects.toThrow("Unsafe terminal integration directory: stopped-turns.");
  await expect(turnHasStopped(path, open.contextEventId)).rejects.toThrow("stopped-turns");
});
