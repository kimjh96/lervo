// ADR-1066, ADR-1094: what removed a code name or a path that a document still states, read from Git
// for its evidence.
import {
  isRepositoryPathName,
  sha256,
  type DocumentFreshnessRemovedName,
} from "@lervo/repository-knowledge";

import {
  freshnessBlob,
  freshnessDeletedPath,
  freshnessGitOrEmpty,
} from "./freshness-git-evidence.js";
import { freshnessBasenameReplacements } from "./freshness-replacement-search.js";

/** Diff lines kept on each side of a removed line that states the name. */
const DIFF_CONTEXT_LINES = 6;
const MAXIMUM_REMOVAL_BYTES = 1_536;
/** The sources of one commit whose lines are read for that; each costs a Git process. */
const MAXIMUM_REMOVED_SOURCES = 16;
/** Where the files of a removed path went: this many of them are named. */
const MAXIMUM_MOVED_FILES = 5;
/** The name may still stand in documents, which are not sources (ADR-1066). */
const SOURCE_PATHSPEC = [".", ":(top,exclude)*.md"];

export interface FreshnessNameRemoval extends DocumentFreshnessRemovedName {
  /**
   * The commit that took the name out of `heldIn`, and the last one that took it out of any
   * source when that is another; none when Git tells neither. For a path, the commit that deleted
   * it, whose `diff` names where its files went.
   */
  removals: Array<{ commit: string; subject: string; diff: string }>;
}

/** Whether a file that Git names here may be named or sent (ADR-1100). */
type IsEvidence = (path: string) => boolean;

/** Git's pattern for the name as a word. */
const wordOf = (name: string) => `(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`;

/** The last commit after `since` that changed how often the paths hold the name as a word. */
async function lastChangeOf(
  root: string,
  name: string,
  range: string,
  pathspec: readonly string[],
): Promise<{ commit: string; subject: string } | null> {
  const output = await freshnessGitOrEmpty(root, [
    ...["log", "-1", "--format=%H%x00%s", "--pickaxe-regex"],
    ...[`-S${wordOf(name)}`, range, "--", ...pathspec],
  ]);
  const [commit, subject] = output.trim().split("\0");
  return commit === undefined || commit === "" ? null : { commit, subject: subject ?? "" };
}

/** A file a commit changed, before and after; `after` is null for a deleted one. */
interface ChangedSource {
  before: string;
  after: string | null;
}

/**
 * The sources in which a commit changed how often the name stands, `heldIn` first. A file is left
 * out when it is no evidence under its name before or after the commit: a renamed file's
 * diff holds the lines of both. The names come from Git's own list, never from the diff's text.
 */
async function sentSources(
  root: string,
  commit: string,
  stated: DocumentFreshnessRemovedName,
  isEvidence: IsEvidence,
): Promise<ChangedSource[]> {
  const output = await freshnessGitOrEmpty(root, [
    ...["show", "--format=", "--name-status", "-z", "-M", "--pickaxe-regex"],
    ...[`-S${wordOf(stated.name)}`, commit, "--", ...SOURCE_PATHSPEC],
  ]);
  const fields = output.split("\0");
  const changed: ChangedSource[] = [];
  for (let at = 0; at < fields.length;) {
    const status = fields[at++]!.trim();
    const before = fields[at++];
    if (before === undefined) break;
    if (status.startsWith("R")) changed.push({ before, after: fields[at++]! });
    else if (status === "D") changed.push({ before, after: null });
    else if (status === "M") changed.push({ before, after: before });
  }
  const sent = ({ before, after }: ChangedSource) =>
    isEvidence(before) && (after === null || isEvidence(after));
  return changed
    .filter(sent)
    .sort(
      (left, right) =>
        Number(right.before === stated.heldIn) - Number(left.before === stated.heldIn),
    )
    .slice(0, MAXIMUM_REMOVED_SOURCES);
}

/** The lines of one source's change: blob against blob, so no other file's bytes can be in it. */
async function changedLines(
  root: string,
  commit: string,
  { before, after }: ChangedSource,
): Promise<string[]> {
  if (after === null) {
    const bytes = await freshnessBlob(root, `${commit}^`, before);
    return bytes === null
      ? []
      : bytes
          .toString("utf8")
          .split("\n")
          .map((line) => `-${line}`);
  }
  const output = await freshnessGitOrEmpty(root, [
    ...["diff", "--no-color", "--no-ext-diff", "--no-textconv", `--unified=${DIFF_CONTEXT_LINES}`],
    ...[`${commit}^:${before}`, `${commit}:${after}`],
  ]);
  const lines = output.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@ "));
  return first < 0 ? [] : lines.slice(first);
}

/** The parts of a commit's diff that took the name out, those of `heldIn` first. */
async function removingDiff(
  root: string,
  commit: string,
  stated: DocumentFreshnessRemovedName,
  isEvidence: IsEvidence,
): Promise<string> {
  const word = new RegExp(`(?<![A-Za-z0-9_])${stated.name}(?![A-Za-z0-9_])`, "u");
  const kept: string[] = [];
  let bytes = 0;
  for (const source of await sentSources(root, commit, stated, isEvidence)) {
    const lines = await changedLines(root, commit, source);
    const near = new Set<number>();
    for (const [index, line] of lines.entries())
      if (line.startsWith("-") && word.test(line))
        for (let at = index - DIFF_CONTEXT_LINES; at <= index + DIFF_CONTEXT_LINES; at += 1)
          if (/^[-+ ]/u.test(lines[at] ?? "")) near.add(at);
    if (near.size === 0) continue;
    for (const line of [
      source.before,
      ...[...near].sort((a, b) => a - b).map((at) => lines[at]!),
    ]) {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > MAXIMUM_REMOVAL_BYTES) return kept.join("\n");
      kept.push(line);
    }
  }
  return kept.join("\n");
}

/** What the evidence for a removed name says before its texts are cut to their bound. */
interface RemovalFacts {
  hash: string;
  /** That the name is gone, and since when the document states it. */
  statement: string;
  removals: FreshnessNameRemoval["removals"];
}

/** Where a commit moved the files of a path, as lines of evidence. */
async function movedTo(
  root: string,
  commit: string,
  path: string,
  isEvidence: IsEvidence,
): Promise<string> {
  const output = await freshnessGitOrEmpty(root, [
    ...["diff", "--name-status", "-z", "-M", "--diff-filter=R", `${commit}^`, commit],
  ]);
  const fields = output.split("\0");
  const moved: string[] = [];
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const [before, after] = [fields[at + 1]!, fields[at + 2]!];
    if (before !== path && !before.startsWith(`${path}/`)) continue;
    if (isEvidence(before) && isEvidence(after)) moved.push(`${before} was renamed to ${after}`);
  }
  const left = moved.length - MAXIMUM_MOVED_FILES;
  return [
    ...moved.slice(0, MAXIMUM_MOVED_FILES),
    ...(left > 0 ? [`and ${left} more files of it were renamed`] : []),
  ].join("\n");
}

/** What deleted a path that the document states, and the current files that carry its name. */
async function removedPathFacts(
  root: string,
  currentRevision: string,
  { name: path, line, writtenIn }: DocumentFreshnessRemovedName,
  isEvidence: IsEvidence,
): Promise<RemovalFacts> {
  const { deletedIn, hash } = await freshnessDeletedPath(root, path, writtenIn);
  const removals: RemovalFacts["removals"] = [];
  if (deletedIn !== "") {
    const subject = await freshnessGitOrEmpty(root, ["show", "-s", "--format=%s", deletedIn]);
    const diff = await movedTo(root, deletedIn, path, isEvidence);
    removals.push({ commit: deletedIn, subject: subject.trim(), diff });
  }
  const namesakes = await freshnessBasenameReplacements(root, path, isEvidence);
  const statement = [
    `${path} does not exist at ${currentRevision}; it did at ${writtenIn}, which wrote line ${line} of the document.`,
    ...(namesakes.length === 0 ? [] : [`Files with its name now: ${namesakes.join(", ")}.`]),
  ].join("\n");
  return { hash, statement, removals };
}

/** What took a code name out of the sources. */
async function removedCodeNameFacts(
  root: string,
  currentRevision: string,
  stated: DocumentFreshnessRemovedName,
  isEvidence: IsEvidence,
): Promise<RemovalFacts> {
  const { name, heldIn, writtenIn } = stated;
  const range = `${writtenIn}..${currentRevision}`;
  const found = [
    await lastChangeOf(root, name, range, [`:(top,literal)${heldIn}`]),
    await lastChangeOf(root, name, range, SOURCE_PATHSPEC),
  ];
  const removals: FreshnessNameRemoval["removals"] = [];
  for (const change of found)
    if (change !== null && !removals.some((item) => item.commit === change.commit))
      removals.push({
        ...change,
        diff: await removingDiff(root, change.commit, stated, isEvidence),
      });
  const current = await freshnessBlob(root, currentRevision, heldIn);
  const hash =
    current === null ? (await freshnessDeletedPath(root, heldIn, writtenIn)).hash : sha256(current);
  const statement = `No source holds ${name} at ${currentRevision}; ${heldIn} held it at ${writtenIn}, which wrote line ${stated.line} of the document.`;
  return { hash, statement, removals };
}

/**
 * The evidence for one removed name, cited at the path that held it. The diffs are dropped, last
 * first, while the text is over `maximumBytes`, and `truncated` reports it.
 */
export async function freshnessNameRemoval(
  root: string,
  currentRevision: string,
  stated: DocumentFreshnessRemovedName,
  maximumBytes: number,
  isEvidence: IsEvidence,
): Promise<{ entry: FreshnessNameRemoval; hash: string; text: string; truncated: boolean }> {
  const factsOf = isRepositoryPathName(stated.name) ? removedPathFacts : removedCodeNameFacts;
  const { hash, statement, removals } = await factsOf(root, currentRevision, stated, isEvidence);
  const textOf = () =>
    [
      stated.heldIn,
      statement,
      ...removals.map(({ commit, subject, diff }) => `${commit} ${subject}\n${diff}`),
    ].join("\n");
  let truncated = false;
  while (removals.length > 0 && Buffer.byteLength(textOf()) > maximumBytes) {
    removals.pop();
    truncated = true;
  }
  return { entry: { ...stated, removals }, hash, text: textOf(), truncated };
}
