// Owner rules changed without the owner's words, by a route the commit gate cannot hold:
// `--no-verify`, a commit made without the hook, or one fetched from another clone. Only Lervo
// writes a generated owner rule, after the owner's words are checked. The watch keeps each rule's
// committed bytes as Lervo last saw them legitimately; its first run records them as they are, so
// earlier changes stay. A rule whose committed bytes differ, and whose newest commit is not
// Lervo's, is put back in a commit of Lervo's on the base branch, and the owner is told after the
// fact; on another branch the owner is only told.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { recordEffectNotice } from "@lervo/project";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "@lervo/repository-knowledge";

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
/** Lervo's own commits carry its identity; anyone can set it, which the spec lists as a limit. */
const LERVO_AUTHOR = /@lervo\.invalid$/u;
export const OWNER_RULE_RESTORE_COMMIT_SUBJECT =
  "docs: restore owner rules changed without the owner's words";
const RESTORED_TRAILER = "Lervo-Owner-Rule-Restored";

export interface ChangedOwnerRule {
  path: string;
  /** The newest commit that changed it, which is not Lervo's. */
  changedBy: string;
  /** The bytes Lervo last saw; null when the rule did not exist then. */
  restoreTo: string | null;
}

export type OwnerRuleRestoreOutcome =
  | { status: "watch_started"; ruleCount: number }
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

/** A path's commits, newest first, with whether Lervo made each and when it was committed. */
async function pathCommits(
  root: string,
  path: string,
): Promise<{ sha: string; lervo: boolean; at: string }[]> {
  const out = await git(root, ["log", "--format=%H%x1f%ae%x1f%cI", "HEAD", "--", path]);
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", email = "", at = ""] = line.split("\x1f");
      return { sha, lervo: LERVO_AUTHOR.test(email), at };
    });
}

interface Watch {
  startedAt: string;
  rules: Map<string, string>;
}

async function readWatch(root: string): Promise<Watch | null> {
  const watch = (await readPrivate(resolve(root, INSTRUCTION_CAPTURE_ROOT, WATCH_FILE))) as {
    startedAt?: unknown;
    rules?: unknown;
  } | null;
  if (
    typeof watch?.startedAt !== "string" ||
    watch.rules === null ||
    typeof watch.rules !== "object"
  )
    return null;
  const rules = Object.entries(watch.rules as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return { startedAt: watch.startedAt, rules: new Map(rules) };
}

async function writeWatch(root: string, watch: Watch): Promise<void> {
  await writePrivate(root, INSTRUCTION_CAPTURE_ROOT, WATCH_FILE, {
    schemaVersion: 2,
    startedAt: watch.startedAt,
    rules: Object.fromEntries(
      [...watch.rules].sort(([left], [right]) => left.localeCompare(right)),
    ),
  });
}

/**
 * The rules whose committed bytes differ from what the watch saw, by a commit not Lervo's. A
 * rule Lervo changed is seen again as it now is. A changed rule goes back to Lervo's newest
 * version since the watch began, or else to what the watch saw.
 */
async function changedRules(root: string, watch: Watch): Promise<ChangedOwnerRule[]> {
  const head = await committedRules(root);
  const known = watch.rules;
  // Commit times have whole seconds; one in the watch's first second counts as since.
  const since = Math.floor(Date.parse(watch.startedAt) / 1000) * 1000;
  const touched = await git(root, [
    "log",
    `--since=${new Date(since).toISOString()}`,
    "--format=",
    "--name-only",
    "HEAD",
    "--",
    GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ]);
  const paths = new Set([
    ...head.keys(),
    ...known.keys(),
    ...touched.split("\n").filter((path) => RULE_PATH.test(path)),
  ]);
  const changed: ChangedOwnerRule[] = [];
  for (const path of [...paths].sort()) {
    const now = head.get(path) ?? null;
    const was = known.get(path) ?? null;
    const commits = await pathCommits(root, path);
    if (commits[0]?.lervo !== false) {
      if (now === null) known.delete(path);
      else known.set(path, now);
      continue;
    }
    const lervo = commits.find((commit) => commit.lervo);
    const restoreTo =
      lervo !== undefined && Date.parse(lervo.at) >= since
        ? await git(root, ["show", `${lervo.sha}:${path}`]).catch(() => null)
        : was;
    if (restoreTo !== now) changed.push({ path, changedBy: commits[0].sha, restoreTo });
  }
  return changed;
}

async function putBack(root: string, rule: ChangedOwnerRule): Promise<void> {
  const target = resolve(root, rule.path);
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
  const root = input.repositoryRoot;
  const watch = await readWatch(root);
  if (watch === null) {
    const rules = await committedRules(root);
    await writeWatch(root, { startedAt: input.now.toISOString(), rules });
    return { status: "watch_started", ruleCount: rules.size };
  }
  const rules = await changedRules(root, watch);
  await writeWatch(root, watch);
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
  const result = await commitKnowledgePaths({
    repositoryRoot: root,
    paths: rules.map((rule) => rule.path),
    subject: OWNER_RULE_RESTORE_COMMIT_SUBJECT,
    trailers: rules.map((rule) => `${RESTORED_TRAILER}: ${rule.path} ${rule.changedBy}`),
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
    reason: `Owner rules were changed without the owner's words (${changedBy(rules)}), so Lervo put them back as it last saw them`,
    crossCheck: { reviewers: [], verdict: "not_cross_checked_restore" },
    undo: "state the rule as you want it in the app, or with lervo knowledge instruction intake at a terminal",
  }).catch(() => undefined);
  return { status: "restored", commit: result.after, rules };
}
