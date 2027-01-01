// ADR-0875: every provider call that judges a session's words against the owner rules, kept
// host-private so a day's calls and tokens can be counted. One file per UTC day of the call's start
// under the main checkout's Lervo state, which every linked worktree shares. A call appends one line
// when it starts and one when it ends, so a call whose process was ended still shows that it was
// made. A day's file is created by its first call, and creating it removes the expired files. A
// process that serves hooks keeps the file open from one line to the next (ADR-1220).
import { chmod, lstat, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { appendToFile } from "./kept-append-file.js";
import { ensurePrivateDirectory } from "./private-state-file.js";

export const JUDGMENT_CALLS_DIRECTORY = ".lervo/state/knowledge/judgment-calls";
/** Days of calls kept: the resident writes yesterday's report, so a late run still reads it. */
export const JUDGMENT_CALL_RETENTION_DAYS = 8;
/** A day's file past this many bytes is read as unreadable rather than counted in part. */
const MAXIMUM_DAY_BYTES = 16 * 1024 * 1024;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/u;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What asked: a tool call's line check, a turn's first `Stop`, the `Stop` after its hold, or the
 * check of what a commit wrote (ADR-0968), or the check of a promise asked again (ADR-1118).
 */
export const JUDGMENT_CALL_SOURCES = [
  "line_check",
  "turn_end",
  "turn_after_hold",
  "written_check",
  "promise_check",
] as const;
export type JudgmentCallSource = (typeof JUDGMENT_CALL_SOURCES)[number];

/** Tokens as every provider reports them; the input includes what the cache held. */
export interface JudgmentCallTokens {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/** A call as it starts. It holds no word, path, or rule; the session only as its sha256. */
export interface JudgmentCallStart {
  id: string;
  at: string;
  source: JudgmentCallSource;
  stage: "judge" | "check";
  provider: string;
  model: string | null;
  sessionDigest: string;
  /** The turn a `Stop` judged. A line check runs before its turn has an entry, and a check of a
   * commit is of no one turn, so each has none. */
  turnKey: string | null;
  /** Where the words a line check judged end in the session's transcript, in bytes. */
  wordsEnd: number | null;
}

/**
 * How a call ended. `not_called`: its time was over before the provider was called, so it cost
 * nothing. `tokens` is null when the provider reported none, as for every failed call.
 */
export interface JudgmentCallEnd {
  status: "answered" | "failed" | "timeout" | "not_called";
  tokens: JudgmentCallTokens | null;
}

/** A recorded call; `end` is null when nothing recorded how it ended. */
export interface JudgmentCall extends JudgmentCallStart {
  end: JudgmentCallEnd | null;
}

const directoryOf = (root: string) => resolve(root, JUDGMENT_CALLS_DIRECTORY);

/** Removes the day files older than the retention, keeping any other file it finds. */
async function prune(directory: string, day: string): Promise<void> {
  const oldest = Date.parse(`${day}T00:00:00.000Z`) - JUDGMENT_CALL_RETENTION_DAYS * DAY_MS;
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    const named = DAY_FILE.exec(name);
    if (named !== null && Date.parse(`${named[1]}T00:00:00.000Z`) < oldest)
      await rm(resolve(directory, name), { force: true });
  }
}

async function appendLine(root: string, day: string, line: unknown): Promise<void> {
  const directory = directoryOf(root);
  await ensurePrivateDirectory(directory);
  const file = resolve(directory, `${day}.jsonl`);
  const existing = await lstat(file).catch(() => null);
  if (existing !== null && !existing.isFile())
    throw Object.assign(new Error("A judgment call file is not a file."), {
      code: "private_state_file_invalid",
    });
  appendToFile(file, `${JSON.stringify(line)}\n`);
  if (existing === null) {
    await chmod(file, 0o600);
    await prune(directory, day);
  }
}

/** Records that a call starts, in the file of the UTC day it starts on. */
export function recordJudgmentCallStart(root: string, start: JudgmentCallStart): Promise<void> {
  return appendLine(root, start.at.slice(0, 10), { kind: "start", ...start });
}

/** Records how a call ended, in the file its start is in. */
export function recordJudgmentCallEnd(
  root: string,
  start: Pick<JudgmentCallStart, "id" | "at">,
  end: JudgmentCallEnd,
): Promise<void> {
  return appendLine(root, start.at.slice(0, 10), { kind: "end", id: start.id, ...end });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const orNull = (value: unknown, is: (value: unknown) => boolean) => value === null || is(value);

function startOf(line: Record<string, unknown>, day: string): JudgmentCallStart | null {
  if (
    line.kind !== "start" ||
    !isText(line.id) ||
    !isText(line.at) ||
    !Number.isFinite(Date.parse(line.at)) ||
    line.at.slice(0, 10) !== day ||
    !(JUDGMENT_CALL_SOURCES as readonly unknown[]).includes(line.source) ||
    (line.stage !== "judge" && line.stage !== "check") ||
    !isText(line.provider) ||
    !orNull(line.model, isText) ||
    !isText(line.sessionDigest) ||
    !orNull(line.turnKey, isText) ||
    !orNull(line.wordsEnd, isCount)
  )
    return null;
  const { kind: _kind, ...start } = line;
  return start as unknown as JudgmentCallStart;
}

const END_STATUSES: readonly unknown[] = ["answered", "failed", "timeout", "not_called"];

function endOf(line: Record<string, unknown>): { id: string; end: JudgmentCallEnd } | null {
  const tokens = line.tokens;
  if (
    line.kind !== "end" ||
    !isText(line.id) ||
    !END_STATUSES.includes(line.status) ||
    (tokens !== null &&
      (!isRecord(tokens) ||
        !isCount(tokens.inputTokens) ||
        !isCount(tokens.cachedInputTokens) ||
        !isCount(tokens.outputTokens)))
  )
    return null;
  return {
    id: line.id,
    end: {
      status: line.status as JudgmentCallEnd["status"],
      tokens: tokens as JudgmentCallTokens | null,
    },
  };
}

/** A day's calls as read. `skipped`: lines that do not read, and ends whose start is not there. */
export type JudgmentCallDay =
  | { status: "read"; calls: JudgmentCall[]; skipped: number }
  /** No file: no call was recorded on the day, which does not say that none was made. */
  | { status: "absent" }
  | { status: "unreadable"; reason: string };

/** The calls that started on a UTC day. A file that cannot be read whole is never read in part. */
export async function readJudgmentCalls(root: string, day: string): Promise<JudgmentCallDay> {
  const file = resolve(directoryOf(root), `${day}.jsonl`);
  let text: string;
  try {
    const stat = await lstat(file);
    if (!stat.isFile()) return { status: "unreadable", reason: "not_a_file" };
    if (stat.size > MAXIMUM_DAY_BYTES) return { status: "unreadable", reason: "too_large" };
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    return code === "ENOENT" ? { status: "absent" } : { status: "unreadable", reason: code };
  }
  const calls = new Map<string, JudgmentCall>();
  // The two lines of a call may land in either order: its start is written beside the call.
  const ends: { id: string; end: JudgmentCallEnd }[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      value = null;
    }
    const start = isRecord(value) ? startOf(value, day) : null;
    const end = isRecord(value) ? endOf(value) : null;
    if (start !== null) calls.set(start.id, { ...start, end: null });
    else if (end !== null) ends.push(end);
    else skipped += 1;
  }
  for (const { id, end } of ends) {
    const call = calls.get(id);
    if (call === undefined) skipped += 1;
    else call.end = end;
  }
  return { status: "read", calls: [...calls.values()], skipped };
}
