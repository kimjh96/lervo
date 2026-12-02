// Owner rules changed without the owner's words, by a route the commit gate cannot hold:
// `--no-verify`, a commit made without the hook, or one fetched from another clone. Only Lervo
// writes a generated owner rule, after the owner's words are checked, and each time it does it
// notes the committed bytes in its watch. A committed rule whose bytes differ from the watch was
// changed, one missing was deleted, and one the watch does not know was added, whoever the commit
// names. The watch's first run records the rules as they are, so earlier changes stay. On the base
// branch the rule is put back in a commit of Lervo's and the owner is told after the fact; on
// another branch the owner is only told.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { recordEffectNotice } from "@lervo/project";
import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  loadRepositoryKnowledgeAuthority,
} from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import { checkoutOnBaseBranch } from "./checkout-base-branch.js";
import { commitKnowledgePaths } from "./knowledge-effect-commit.js";
import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const execute = promisify(execFile);
const WATCH_FILE = "owner-rule-watch.json";
const RULE_PATH = /^docs\/instructions\/generated\/rule_[a-f0-9]{24}\.md$/u;
export const OWNER_RULE_RESTORE_COMMIT_SUBJECT =
  "docs: restore owner rules changed without the owner's words";
const RESTORED_TRAILER = "Lervo-Owner-Rule-Restored";

export interface ChangedOwnerRule {
  path: string;
  /** The newest commit that changed it. */
  changedBy: string;
  /**
   * What the base branch held when Lervo last wrote it there: bytes, or null when it did not
   * exist. Undefined when no such state is found, and the rule is then only named.
   */
  restoreTo: string | null | undefined;
}

export type OwnerRuleRestoreOutcome =
  | { status: "watch_started"; ruleCount: number }
  /** The store holds the owner rules, so there are no rule files to watch. */
  | { status: "store_authority" }
  | { status: "unchanged" }
  | { status: "noticed"; branch: string | null; rules: ChangedOwnerRule[] }
  | { status: "restored"; commit: string; rules: ChangedOwnerRule[] }
  | { status: "not_committed"; reason: string; rules: ChangedOwnerRule[] };

async function git(root: string, args: string[]): Promise<string> {
  return (await execute("git", ["-C", root, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout;
}

/** The generated owner rules HEAD holds, by path. */
async function committedRules(root: string): Promise<Map<string, string>> {
  const listed = await git(root, [
    "ls-tree",
    "-r",
    "--name-only",
    "HEAD",
    "--",
    GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ]);
  const rules = new Map<string, string>();
  for (const path of listed.split("\n").filter((item) => RULE_PATH.test(item)))
    rules.set(path, await git(root, ["show", `HEAD:${path}`]));
  return rules;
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
  const watch = (await readPrivate(resolve(root, INSTRUCTION_CAPTURE_ROOT, WATCH_FILE))) as {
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
  await writePrivate(await watchRoot(checkout), INSTRUCTION_CAPTURE_ROOT, WATCH_FILE, {
    schemaVersion: 3,
    rules: Object.fromEntries(
      [...watch.rules].sort(([left], [right]) => left.localeCompare(right)),
    ),
  });
}

const containsCommit = (root: string, commit: string): Promise<boolean> =>
  git(root, ["merge-base", "--is-ancestor", commit, "HEAD"]).then(
    () => true,
    () => false,
  );

/** The newest note of a rule whose commit HEAD contains; null when there is none. */
async function heldTo(root: string, notes: readonly RuleNote[]): Promise<RuleNote | null> {
  for (const note of [...notes].reverse()) if (await containsCommit(root, note.commit)) return note;
  return null;
}

/**
 * Whether HEAD holds bytes Lervo wrote, after the note HEAD is held to, on a branch HEAD does not
 * contain, as a squash, rebase, or cherry-pick brings them under another commit. An absence
 * never counts, so a deleted rule is always found; nor do bytes noted before the note HEAD is
 * held to, so turning a rule back to anything Lervo wrote earlier is found.
 */
async function broughtFromElsewhere(
  root: string,
  later: readonly RuleNote[],
  state: RuleState,
): Promise<boolean> {
  if (state === ABSENT) return false;
  for (const note of later)
    if (note.state === state && !(await containsCommit(root, note.commit))) return true;
  return false;
}

/** The rules HEAD holds in another state than Lervo last wrote on this branch. */
async function changedRules(root: string, watch: Watch): Promise<ChangedOwnerRule[]> {
  const head = await committedRules(root);
  const changed: ChangedOwnerRule[] = [];
  for (const path of [...new Set([...head.keys(), ...watch.rules.keys()])].sort()) {
    const notes = watch.rules.get(path) ?? [];
    const note = await heldTo(root, notes);
    const state = stateOf(head.get(path) ?? null);
    if (state === (note?.state ?? ABSENT)) continue;
    const later = note === null ? notes : notes.slice(notes.lastIndexOf(note) + 1);
    if (await broughtFromElsewhere(root, later, state)) continue;
    const [newest = ""] = (await git(root, ["log", "-1", "--format=%H", "HEAD", "--", path]))
      .trim()
      .split("\n");
    const restoreTo =
      note === null || note.state === ABSENT
        ? null
        : await git(root, ["show", `${note.commit}:${path}`]).catch(() => undefined);
    changed.push({ path, changedBy: newest, restoreTo });
  }
  return changed;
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

async function putBack(root: string, rule: ChangedOwnerRule): Promise<void> {
  const target = resolve(root, rule.path);
  if (rule.restoreTo === undefined) return;
  if (rule.restoreTo === null) {
    await rm(target, { force: true });
    return;
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, rule.restoreTo);
}

const changedBy = (rules: readonly ChangedOwnerRule[]): string =>
  rules.map((rule) => rule.changedBy.slice(0, 9)).join(", ");

/**
 * Records the rules as they are on the first run; afterwards puts back each rule changed without
 * the owner's words, on the base branch, or tells the owner on another branch.
 */
export async function restoreOwnerRulesChangedWithoutWords(input: {
  repositoryRoot: string;
  now: Date;
}): Promise<OwnerRuleRestoreOutcome> {
  return withOwnerRuleWatchLock(input.repositoryRoot, () => restoreLocked(input));
}

async function restoreLocked(input: {
  repositoryRoot: string;
  now: Date;
}): Promise<OwnerRuleRestoreOutcome> {
  const root = input.repositoryRoot;
  // Once the store holds the owner rules, the migration removes their files on purpose.
  if ((await loadRepositoryKnowledgeAuthority(root).catch(() => "repository")) === "store")
    return { status: "store_authority" };
  const watch = await readWatch(root);
  if (watch === null) {
    const rules = await committedRules(root);
    const commit = (await git(root, ["rev-parse", "HEAD"])).trim();
    await writeWatch(root, {
      rules: new Map(
        [...rules].map(([path, content]) => [path, [{ state: stateOf(content), commit }]]),
      ),
    });
    return { status: "watch_started", ruleCount: rules.size };
  }
  const rules = await changedRules(root, watch);
  if (rules.length === 0) return { status: "unchanged" };
  const base = await checkoutOnBaseBranch(root);
  if (!base.onBase) {
    await recordEffectNotice(root, {
      noticeId: `owner_rule_changed:${rules.map((rule) => rule.changedBy).join(",")}`.slice(0, 128),
      occurredAt: input.now.toISOString(),
      effect: "owner_rule_changed_without_words",
      targets: rules.map((rule) => rule.path),
      reason: `Owner rules were changed without the owner's words on branch ${base.branch ?? "(detached)"} (${changedBy(rules)}); Lervo puts them back only on ${base.base ?? "the base branch"}`,
      crossCheck: { reviewers: [], verdict: "not_cross_checked_notice" },
      undo: "none: nothing was changed on this branch",
    }).catch(() => undefined);
    return { status: "noticed", branch: base.branch, rules };
  }
  for (const rule of rules) await putBack(root, rule);
  const restorable = rules.filter((rule) => rule.restoreTo !== undefined);
  const result = await commitKnowledgePaths({
    repositoryRoot: root,
    paths: restorable.map((rule) => rule.path),
    subject: OWNER_RULE_RESTORE_COMMIT_SUBJECT,
    trailers: restorable.map((rule) => `${RESTORED_TRAILER}: ${rule.path} ${rule.changedBy}`),
  });
  if (result.status !== "committed") {
    // Nothing a person wrote is lost: the changed bytes are in the commit that changed them.
    for (const rule of rules)
      await git(root, ["checkout", "HEAD", "--", rule.path]).catch(() => undefined);
    return { status: "not_committed", reason: result.reason, rules };
  }
  await recordEffectNotice(root, {
    noticeId: `owner_rule_restored:${result.after}`,
    occurredAt: input.now.toISOString(),
    effect: "owner_rule_restored",
    targets: rules.map((rule) => rule.path),
    reason: `Owner rules were changed without the owner's words (${changedBy(rules)}), so Lervo put them back as it last wrote them on this branch`,
    crossCheck: { reviewers: [], verdict: "not_cross_checked_restore" },
    undo: "state the rule as you want it in the app, or with lervo knowledge instruction intake at a terminal",
  }).catch(() => undefined);
  return { status: "restored", commit: result.after, rules };
}
