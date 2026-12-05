// ADR-0725, decision 3: a release pull request merges only when its head contains the base, and
// while it is brought up to date, other agents' merges wait in a release merge window. Both read
// local Git after the hook's fetch. The window lives in the clone's common Git directory, so every
// worktree of the clone on this host reads the same one.
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

import { RELEASE_PREPARATION_AUTHOR, RELEASE_PREPARATION_SUBJECT } from "./release-merge-hold.js";

const execute = promisify(execFile);

/** The ADE preparation subject (ADR-0615); an agent prepares the ADE, so any author counts. */
export const ADE_PREPARATION_SUBJECT = "chore(ade): prepare release";
/** How long one refused release merge keeps the window open. */
export const RELEASE_MERGE_WINDOW_MS = 60 * 60 * 1000;
/** The longest a window stays open after it first opened, however often it is extended. */
export const MAXIMUM_RELEASE_MERGE_WINDOW_MS = 3 * 60 * 60 * 1000;
/** The window record, under the clone's common Git directory. */
export const RELEASE_MERGE_WINDOW = "lervo/release-merge-window.json";
/** Commits of a pull request read when looking for its preparation. */
const HEAD_LOOKBACK = 64;
const COMMIT = /^[0-9a-f]{40,64}$/u;

export interface ReleaseMergeWindow {
  readonly schemaVersion: 1;
  /** The release pull request the window waits for, or null when the merge named a branch. */
  readonly pullRequest: number | null;
  /** Its preparation commit; the window closes once the base contains it. */
  readonly preparation: string;
  readonly openedAt: string;
  readonly expiresAt: string;
  readonly sessionDigest: string;
  readonly agentId: string | null;
}

async function git(root: string, args: string[]): Promise<{ status: number; stdout: string }> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 10_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { status: 0, stdout };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "number") return { status: code, stdout: "" };
    throw error;
  }
}

/** Whether `ancestor` is reachable from `commit`; any Git failure other than "no" throws. */
export async function gitContains(
  root: string,
  ancestor: string,
  commit: string,
): Promise<boolean> {
  const { status } = await git(root, ["merge-base", "--is-ancestor", ancestor, commit]);
  if (status === 0 || status === 1) return status === 0;
  throw new Error("release_window_git_failed");
}

/**
 * The newest release preparation that `head` adds over `base`, or null when it carries none: the
 * release bot's `chore(cli): prepare release`, or a `chore(ade): prepare release` by anyone.
 */
export async function releasePreparation(
  root: string,
  base: string,
  head: string,
): Promise<string | null> {
  const { status, stdout } = await git(root, [
    "log",
    `--max-count=${HEAD_LOOKBACK}`,
    "--format=%H%x00%an%x00%s",
    `${base}..${head}`,
    "--",
  ]);
  if (status !== 0) throw new Error("release_window_git_failed");
  for (const line of stdout.split("\n")) {
    const [sha, author, subject] = line.split("\0");
    if (sha === undefined || !COMMIT.test(sha)) continue;
    if (
      (subject === RELEASE_PREPARATION_SUBJECT && author === RELEASE_PREPARATION_AUTHOR) ||
      subject === ADE_PREPARATION_SUBJECT
    )
      return sha;
  }
  return null;
}

async function windowPath(root: string): Promise<string> {
  const { status, stdout } = await git(root, ["rev-parse", "--git-common-dir"]);
  if (status !== 0) throw new Error("release_window_git_failed");
  const common = stdout.trim();
  return resolve(isAbsolute(common) ? common : resolve(root, common), RELEASE_MERGE_WINDOW);
}

function parsedWindow(value: unknown): ReleaseMergeWindow | null {
  const entry = value as Record<string, unknown> | null;
  if (
    entry?.schemaVersion !== 1 ||
    (entry.pullRequest !== null && !Number.isSafeInteger(entry.pullRequest)) ||
    typeof entry.preparation !== "string" ||
    !COMMIT.test(entry.preparation) ||
    typeof entry.openedAt !== "string" ||
    Number.isNaN(Date.parse(entry.openedAt)) ||
    typeof entry.expiresAt !== "string" ||
    Number.isNaN(Date.parse(entry.expiresAt)) ||
    typeof entry.sessionDigest !== "string" ||
    (entry.agentId !== null && typeof entry.agentId !== "string")
  )
    return null;
  return entry as unknown as ReleaseMergeWindow;
}

/** The window open at `now`, or null when none is recorded, it expired, or it does not read. */
/** The recorded window, open or not, or null when none is recorded or it does not read. */
async function recordedWindow(root: string): Promise<ReleaseMergeWindow | null> {
  const text = await readFile(await windowPath(root), "utf8").catch(() => null);
  if (text === null) return null;
  try {
    return parsedWindow(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The window open at `now`, or null when none is recorded, it expired, or it does not read. */
export async function readReleaseMergeWindow(
  root: string,
  now: Date,
): Promise<ReleaseMergeWindow | null> {
  const window = await recordedWindow(root);
  return window !== null && Date.parse(window.expiresAt) > now.getTime() ? window : null;
}

/**
 * Opens the window for a release pull request, or moves the end of its window an hour past
 * `now`. The record of a preparation stays after its window ends, so one preparation never holds
 * merges for more than three hours in all, however often it is refused: past that, it returns
 * null and holds nothing. Written whole and then renamed, so a reader never sees half a record.
 */
export async function openReleaseMergeWindow(
  root: string,
  input: Omit<ReleaseMergeWindow, "schemaVersion" | "openedAt" | "expiresAt">,
  now: Date,
): Promise<ReleaseMergeWindow | null> {
  const recorded = await recordedWindow(root);
  const openedAt =
    recorded !== null && recorded.preparation === input.preparation
      ? recorded.openedAt
      : now.toISOString();
  const expiresAt = Math.min(
    now.getTime() + RELEASE_MERGE_WINDOW_MS,
    Date.parse(openedAt) + MAXIMUM_RELEASE_MERGE_WINDOW_MS,
  );
  if (expiresAt <= now.getTime()) return null;
  const window: ReleaseMergeWindow = {
    schemaVersion: 1,
    ...input,
    openedAt,
    expiresAt: new Date(expiresAt).toISOString(),
  };
  const path = await windowPath(root);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(window)}\n`, { mode: 0o600 });
  await rename(temporary, path);
  return window;
}

/** The subject the main guard gives its revert commits (ADR-0725, decision 2). */
const GUARD_REVERT = /^revert: undo #\d+, which turned main red$/u;
const GUARD_AUTHOR = "github-actions[bot]";

/** Whether `head` is a main guard revert, which a release merge window never holds. */
export async function guardRevert(root: string, head: string): Promise<boolean> {
  const { status, stdout } = await git(root, ["log", "-1", "--format=%an%x00%s", head]);
  if (status !== 0) throw new Error("release_window_git_failed");
  const [author, subject] = stdout.trim().split("\0");
  return author === GUARD_AUTHOR && GUARD_REVERT.test(subject ?? "");
}
