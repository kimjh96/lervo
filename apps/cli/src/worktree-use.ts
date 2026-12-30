// When something last used a worktree and each directory in it that a tool can make again: what the
// tidying of resting places decides by (ADR-0888, ADR-0964).
import { lstat, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  outputKind,
  tagged,
  toolMarkKinds,
  type OutputKind,
} from "./conversation-worktree-marks.js";
import { outputMarkMemory, type OutputMarkMemory } from "./output-mark-memory.js";
import type { FoundOutput } from "./resting-output.js";
import { runGit } from "./workspace-base-git.js";
import { ignoredEntries, listed } from "./worktree-listing.js";

/** Where a cleared directory goes first, in the worktree's own Git directory. */
const CLEARED = "lervo-cleared-output";
/** Enough of the end of a `HEAD` log to hold its last line. */
const LOG_TAIL_BYTES = 64 * 1024;

/** Only what is not there has no time; anything else that does not read is unknown, and rejects. */
function absentAs<Value>(value: Value) {
  return (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return value;
    throw error;
  };
}
/** When the path itself last changed; 0 when nothing stands there. */
const changedAt = (path: string) => lstat(path).then(({ mtimeMs }) => mtimeMs, absentAs(0));
const latest = (times: readonly number[]) => times.reduce((a, b) => Math.max(a, b), 0);

export const gitDirectoryOf = (worktree: string) =>
  runGit(worktree, ["rev-parse", "--absolute-git-dir"]);

/** The worktree's directory for what a pass cleared and is about to delete. */
export const clearedOutputIn = async (worktree: string) =>
  resolve(await gitDirectoryOf(worktree), CLEARED);

/**
 * When `HEAD` last moved, by the last line of its log. Git rewrites the file when it collects
 * garbage, so its own time says nothing; it stands in only for a last line that does not read. A
 * log that is missing or empty tells of no move.
 */
async function headMovedAt(git: string): Promise<number> {
  const path = resolve(git, "logs/HEAD");
  const file = await open(path).catch(absentAs(null));
  if (file === null) return 0;
  try {
    const { size, mtimeMs } = await file.stat();
    if (size === 0) return 0;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(size - start),
      0,
      size - start,
      start,
    );
    const last = buffer.subarray(0, bytesRead).toString("utf8").trimEnd().split("\n").at(-1) ?? "";
    const seconds = /> (\d+) [+-]\d{4}(?:\t|$)/u.exec(last)?.[1];
    return seconds === undefined ? mtimeMs : Number(seconds) * 1000;
  } finally {
    await file.close();
  }
}

/** When a tool last wrote at the top of a directory it marked, or the directory itself changed. */
async function writtenAt(directory: string): Promise<number> {
  const entries = await readdir(directory);
  const times = await Promise.all(entries.map((entry) => changedAt(resolve(directory, entry))));
  return latest([await changedAt(directory), ...times]);
}

interface KnownOutput {
  /** Relative to the worktree. */
  readonly path: string;
  readonly kind: OutputKind;
}

/** The directories a tool marked, or that hold only what tags covered at the same path. */
async function knownOutput(worktree: string, memory: OutputMarkMemory): Promise<KnownOutput[]> {
  const markOf = await toolMarkKinds(worktree, new Set(await listed(worktree, "--cached")));
  const known: KnownOutput[] = [];
  for (const path of await ignoredEntries(worktree)) {
    if (!path.endsWith("/")) continue;
    const mark = await markOf(path);
    if (mark !== null) known.push({ path, kind: mark });
    else if (await memory.knows(path))
      known.push({ path, kind: await outputKind(resolve(worktree, path)) });
  }
  return known;
}

/** The last sign of use of the worktree itself. */
async function usedAtBy(worktree: string, output: readonly KnownOutput[]): Promise<number> {
  const git = await gitDirectoryOf(worktree);
  return latest([
    await changedAt(resolve(git, "index")),
    await headMovedAt(git),
    ...(await Promise.all(output.map(({ path }) => writtenAt(resolve(worktree, path))))),
  ]);
}

export const worktreeUsedAt = async (worktree: string) =>
  usedAtBy(worktree, await knownOutput(worktree, await outputMarkMemory(worktree)));

/**
 * The output of one worktree. Who works with what was installed only reads it, so the worktree's
 * use is its use: `preparedAt`, when a session was last prepared there, or a later sign. What was
 * built is used when something in it changes; the time given here is only that of its top.
 */
export async function lookAtOutput(worktree: string, preparedAt: number): Promise<FoundOutput[]> {
  // What a pass that was stopped had moved out is of no use to anyone.
  await rm(await clearedOutputIn(worktree), { recursive: true, force: true }).catch(
    () => undefined,
  );
  const memory = await outputMarkMemory(worktree);
  const known = await knownOutput(worktree, memory);
  const worktreeUse = {
    directory: worktree,
    at: Math.max(preparedAt, await usedAtBy(worktree, known)),
  };
  const found: FoundOutput[] = [];
  for (const { path, kind } of known) {
    const directory = resolve(worktree, path);
    const use = kind === "installed" ? worktreeUse : { directory, at: await writtenAt(directory) };
    found.push({ worktree, path, kind, use, worktreeUse });
    if (await tagged(directory)) await memory.learn(path);
  }
  await memory.keep();
  return found;
}
