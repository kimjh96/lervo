// Owner rules changed without the owner's words, by a route the commit gate cannot hold:
// `--no-verify`, a commit made without the hook, or one fetched from another clone. Only Lervo
// writes a generated owner rule, after the owner's words are checked, so a rule file whose newest
// change since the watch began is not Lervo's is put back as Lervo last wrote it, in a commit of
// Lervo's, and the owner is told after the fact. Changes from before the watch began are left as
// they are: the first run only records where it begins.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { recordEffectNotice } from "@lervo/project";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "@lervo/repository-knowledge";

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
const MAXIMUM_COMMITS = 512;

export interface RestoredOwnerRule {
  path: string;
  /** The commit that changed it without the owner's words. */
  changedBy: string;
  /** The commit whose content was put back; the file is deleted when absent there. */
  restoredFrom: string;
}

export type OwnerRuleRestoreOutcome =
  | { status: "watch_started"; baseline: string }
  | { status: "unchanged" }
  | { status: "restored"; commit: string; rules: RestoredOwnerRule[] }
  | { status: "not_committed"; reason: string; rules: RestoredOwnerRule[] };

async function git(root: string, args: string[]): Promise<string> {
  return (await execute("git", ["-C", root, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout;
}

interface PathCommit {
  sha: string;
  lervo: boolean;
}

/** Each rule path's commits since `baseline`, newest first, and whether each is Lervo's. */
async function ruleHistory(root: string, baseline: string): Promise<Map<string, PathCommit[]>> {
  const out = await git(root, [
    "log",
    `--max-count=${MAXIMUM_COMMITS}`,
    "--no-renames",
    "--format=%x1e%H%x1f%ae",
    "--name-only",
    `${baseline}..HEAD`,
    "--",
    GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ]);
  const history = new Map<string, PathCommit[]>();
  for (const record of out.split("\x1e").slice(1)) {
    const [head = "", ...paths] = record.split("\n");
    const [sha = "", email = ""] = head.split("\x1f");
    const commit = { sha, lervo: LERVO_AUTHOR.test(email.trim()) };
    for (const path of paths.map((item) => item.trim()).filter((item) => RULE_PATH.test(item)))
      history.set(path, [...(history.get(path) ?? []), commit]);
  }
  return history;
}

/** The rules whose newest change since `baseline` is not Lervo's, and what to put back. */
export async function findOwnerRulesChangedWithoutWords(
  root: string,
  baseline: string,
): Promise<RestoredOwnerRule[]> {
  const changed: RestoredOwnerRule[] = [];
  for (const [path, commits] of await ruleHistory(root, baseline)) {
    const newest = commits[0];
    if (newest === undefined || newest.lervo) continue;
    changed.push({
      path,
      changedBy: newest.sha,
      restoredFrom: commits.find((commit) => commit.lervo)?.sha ?? baseline,
    });
  }
  return changed.sort((left, right) => left.path.localeCompare(right.path));
}

async function putBack(root: string, rule: RestoredOwnerRule): Promise<void> {
  const target = resolve(root, rule.path);
  const content = await git(root, ["show", `${rule.restoredFrom}:${rule.path}`]).catch(() => null);
  if (content === null) {
    await rm(target, { force: true });
    return;
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}

/**
 * Begins the watch at HEAD on its first run; afterwards restores each owner rule changed without
 * the owner's words since then, commits that as Lervo, and records an after-the-fact notice.
 */
export async function restoreOwnerRulesChangedWithoutWords(input: {
  repositoryRoot: string;
  now: Date;
}): Promise<OwnerRuleRestoreOutcome> {
  const root = input.repositoryRoot;
  const watch = (await readPrivate(resolve(root, INSTRUCTION_CAPTURE_ROOT, WATCH_FILE))) as {
    baseline?: unknown;
  } | null;
  if (typeof watch?.baseline !== "string") {
    const baseline = (await git(root, ["rev-parse", "HEAD"])).trim();
    await writePrivate(root, INSTRUCTION_CAPTURE_ROOT, WATCH_FILE, { schemaVersion: 1, baseline });
    return { status: "watch_started", baseline };
  }
  const rules = await findOwnerRulesChangedWithoutWords(root, watch.baseline);
  if (rules.length === 0) return { status: "unchanged" };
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
    reason: `Owner rules were changed without the owner's words (${rules.map((rule) => rule.changedBy.slice(0, 9)).join(", ")}), so Lervo put them back as it last wrote them`,
    crossCheck: { reviewers: [], verdict: "not_cross_checked_restore" },
    undo: "state the rule as you want it in the app, or with lervo knowledge instruction intake at a terminal",
  }).catch(() => undefined);
  return { status: "restored", commit: result.after, rules };
}
