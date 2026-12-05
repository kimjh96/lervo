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

/** Which release pull request a window waits for: its number, or its branch when unnumbered. */
export interface ReleaseMergeKey {
  readonly pullRequest: number | null;
  readonly branch: string | null;
}

export interface ReleaseMergeWindow extends ReleaseMergeKey {
  readonly schemaVersion: 1;
  /** Its newest preparation seen; the window closes once the base contains it. */
  readonly preparation: string;
  readonly openedAt: string;
  readonly expiresAt: string;
  readonly sessionDigest: string;
  readonly agentId: string | null;
}

/** The record holds one window per release pull request, the CLI's and the ADE's apart. */
const MAXIMUM_WINDOWS = 8;

/** Whether a merge names the release pull request a window waits for. */
export function sameRelease(window: ReleaseMergeKey, key: ReleaseMergeKey): boolean {
  if (window.pullRequest !== null && key.pullRequest !== null)
    return window.pullRequest === key.pullRequest;
  return window.branch !== null && window.branch === key.branch;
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
    (entry.branch !== null && typeof entry.branch !== "string") ||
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

/**
 * Every recorded window, open or not. No record means none. A record that cannot be read or is not
 * one Lervo wrote throws, so the merge is refused instead of passing (rule_71ba2fb3).
 */
async function recordedWindows(root: string): Promise<ReleaseMergeWindow[]> {
  const path = await windowPath(root);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return [];
    throw new Error("release_window_unreadable", { cause: error });
  }
  let windows: unknown;
  try {
    windows = (JSON.parse(text) as { windows?: unknown }).windows;
  } catch (error) {
    throw new Error("release_window_unreadable", { cause: error });
  }
  if (!Array.isArray(windows)) throw new Error("release_window_unreadable");
  const parsed = windows.map(parsedWindow);
  if (parsed.some((window) => window === null)) throw new Error("release_window_unreadable");
  return parsed as ReleaseMergeWindow[];
}

/** The windows open at `now`. */
export async function readReleaseMergeWindows(
  root: string,
  now: Date,
): Promise<ReleaseMergeWindow[]> {
  return (await recordedWindows(root)).filter(
    (window) => Date.parse(window.expiresAt) > now.getTime(),
  );
}

async function writeWindows(root: string, windows: readonly ReleaseMergeWindow[]): Promise<void> {
  const path = await windowPath(root);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ windows: windows.slice(-MAXIMUM_WINDOWS) })}\n`, {
    mode: 0o600,
  });
  await rename(temporary, path);
}

/**
 * Opens the window of a release pull request, or moves the end of its window an hour past `now`
 * and records its newest preparation. A window stays recorded after it ends, so one release pull
 * request holds merges for at most three hours in all; past that, it returns null.
 */
export async function openReleaseMergeWindow(
  root: string,
  input: Omit<ReleaseMergeWindow, "schemaVersion" | "openedAt" | "expiresAt">,
  now: Date,
): Promise<ReleaseMergeWindow | null> {
  const windows = await recordedWindows(root);
  const recorded = windows.find((window) => sameRelease(window, input));
  const openedAt = recorded?.openedAt ?? now.toISOString();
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
  await writeWindows(root, [...windows.filter((other) => other !== recorded), window]);
  return window;
}

/**
 * Records a release pull request's newest preparation in its open window, when an up-to-date head
 * merges: a refreshed candidate makes a new preparation, and the window closes once the base has it.
 */
export async function moveReleaseMergeWindow(
  root: string,
  key: ReleaseMergeKey,
  preparation: string,
  now: Date,
): Promise<void> {
  const windows = await recordedWindows(root);
  const open = windows.find(
    (window) => sameRelease(window, key) && Date.parse(window.expiresAt) > now.getTime(),
  );
  if (open === undefined || open.preparation === preparation) return;
  await writeWindows(
    root,
    windows.map((window) => (window === open ? { ...open, preparation } : window)),
  );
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
