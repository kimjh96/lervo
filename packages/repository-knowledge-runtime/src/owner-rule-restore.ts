// The owner-rule watch's notes (ADR-0708 step 1 removed the check that read them). Each time Lervo
// applies or retires a generated owner rule under `docs/instructions/generated/`, it notes the
// committed bytes under one lock with the commit. Step 2 of ADR-0708 removes the notes with the
// file apply and retire that write them.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { inOneOrder } from "@lervo/name-order-contract";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const execute = promisify(execFile);
export const WATCH_FILE = "owner-rule-watch.json";
const RULE_PATH = /^docs\/instructions\/generated\/rule_[a-f0-9]{24}\.md$/u;

async function git(root: string, args: string[]): Promise<string> {
  return (await execute("git", ["-C", root, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout;
}

/** A rule's state: the sha256 of its bytes, or `absent`. */
type RuleState = string;
const ABSENT = "absent";
/** The notes kept per rule: enough for every branch a rule waits on, and never unbounded. */
const MAXIMUM_NOTES = 32;

const stateOf = (content: string | null): RuleState =>
  content === null ? ABSENT : createHash("sha256").update(content).digest("hex");

/** A state Lervo wrote, and the commit that holds it. */
interface RuleNote {
  state: RuleState;
  commit: string;
}

/**
 * Every state of each rule Lervo wrote, on any branch, oldest first. A branch is held to the
 * newest note whose commit it contains, so a note on a branch not merged yet changes nothing
 * elsewhere; a rule with no such note was never written by Lervo there, so its state is `absent`.
 */
interface Watch {
  rules: Map<string, RuleNote[]>;
}

/**
 * The checkout that holds the repository's one watch: the main checkout, which every linked
 * worktree shares a Git directory with, so a rule noted from any of them is noted for all.
 */
async function watchRoot(root: string): Promise<string> {
  const common = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    .then((out) => out.trim())
    .catch(() => "");
  return basename(common) === ".git" ? dirname(common) : root;
}

/** A writer holds it for seconds at most; a background check may wait behind several. */
const WATCH_LOCK_WAIT_MS = 60_000;

/**
 * Runs `work` alone among every writer and reader of the repository's watch, in any worktree or
 * process: a rule's commit and its note, or one whole check, so neither sees the other halfway.
 */
export async function withOwnerRuleWatchLock<T>(
  checkout: string,
  work: () => Promise<T>,
): Promise<T> {
  const lock = resolve(
    await watchRoot(checkout),
    INSTRUCTION_CAPTURE_ROOT,
    "owner-rule-watch.lock",
  );
  return withSqliteFileLock(lock, work, { waitMs: WATCH_LOCK_WAIT_MS });
}

async function readWatch(checkout: string): Promise<Watch | null> {
  const root = await watchRoot(checkout);
  const watch = (await readPrivate(
    root,
    INSTRUCTION_CAPTURE_ROOT,
    WATCH_FILE,
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  )) as {
    schemaVersion?: unknown;
    rules?: unknown;
  } | null;
  if (watch?.schemaVersion !== 3 || watch.rules === null || typeof watch.rules !== "object")
    return null;
  const rules = Object.entries(watch.rules as Record<string, unknown>).filter(
    (entry): entry is [string, RuleNote[]] =>
      Array.isArray(entry[1]) &&
      entry[1].every(
        (note: Partial<RuleNote>) =>
          typeof note?.state === "string" && typeof note.commit === "string",
      ),
  );
  return { rules: new Map(rules) };
}

async function writeWatch(checkout: string, watch: Watch): Promise<void> {
  await writePrivate(
    await watchRoot(checkout),
    INSTRUCTION_CAPTURE_ROOT,
    WATCH_FILE,
    {
      schemaVersion: 3,
      rules: Object.fromEntries(
        [...watch.rules].sort(([left], [right]) => inOneOrder(left, right)),
      ),
    },
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  );
}

/**
 * Notes the committed bytes of rules Lervo just wrote, applied, or retired, so the watch sees
 * them as Lervo's. Before the watch begins there is nothing to note: its first run records them.
 */
export async function noteOwnerRuleWrites(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<void> {
  await withOwnerRuleWatchLock(repositoryRoot, () => noteLocked(repositoryRoot, paths));
}

/** `noteOwnerRuleWrites` for a caller that holds the watch lock already. */
export async function noteLocked(repositoryRoot: string, paths: readonly string[]): Promise<void> {
  const watch = await readWatch(repositoryRoot);
  if (watch === null) return;
  const commit = (await git(repositoryRoot, ["rev-parse", "HEAD"])).trim();
  for (const path of paths.filter((item) => RULE_PATH.test(item))) {
    const content = await git(repositoryRoot, ["show", `HEAD:${path}`]).catch(() => null);
    const notes = watch.rules.get(path) ?? [];
    watch.rules.set(path, [...notes, { state: stateOf(content), commit }].slice(-MAXIMUM_NOTES));
  }
  await writeWatch(repositoryRoot, watch);
}
