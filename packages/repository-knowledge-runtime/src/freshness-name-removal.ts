// ADR-1066: what removed a code name that a document still states, read from Git for its evidence.
import {
  removedNameSourceAllowed,
  sha256,
  type DocumentFreshnessRemovedName,
} from "@lervo/repository-knowledge";

import {
  freshnessBlob,
  freshnessDeletedPath,
  freshnessGitOrEmpty,
} from "./freshness-git-evidence.js";

/** Diff lines kept on each side of a removed line that states the name. */
const DIFF_CONTEXT_LINES = 6;
const MAXIMUM_REMOVAL_BYTES = 1_536;
/** The name may still stand in documents, which are not sources (ADR-1066). */
const SOURCE_PATHSPEC = [".", ":(top,exclude)*.md"];

export interface FreshnessNameRemoval extends DocumentFreshnessRemovedName {
  /**
   * The commit that took the name out of `heldIn`, and the last one that took it out of any
   * source when that is another; none when Git tells neither.
   */
  removals: Array<{ commit: string; subject: string; diff: string }>;
}

/** The last commit after `since` that changed how often the paths hold the name as a word. */
async function lastChangeOf(
  root: string,
  name: string,
  range: string,
  pathspec: readonly string[],
): Promise<{ commit: string; subject: string } | null> {
  const output = await freshnessGitOrEmpty(root, [
    ...["log", "-1", "--format=%H%x00%s", "--pickaxe-regex"],
    ...[`-S(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`, range, "--", ...pathspec],
  ]);
  const [commit, subject] = output.trim().split("\0");
  return commit === undefined || commit === "" ? null : { commit, subject: subject ?? "" };
}

/** A diff's lines by file, without the files whose bytes are never sent. */
function sentFileDiffs(diff: string): Array<{ path: string; lines: string[] }> {
  return diff
    .split(/^(?=diff --git )/mu)
    .map((text) => ({ path: /^--- a\/(.+)$/mu.exec(text)?.[1] ?? "", lines: text.split("\n") }))
    .filter(({ path }) => removedNameSourceAllowed(path));
}

/** The parts of a commit's diff that took the name out, those of `heldIn` first. */
async function removingDiff(
  root: string,
  commit: string,
  stated: DocumentFreshnessRemovedName,
): Promise<string> {
  const raw = await freshnessGitOrEmpty(root, [
    ...["show", "--format=", "--no-color", "-M", `--unified=${DIFF_CONTEXT_LINES}`],
    ...[`-S${stated.name}`, commit, "--", ...SOURCE_PATHSPEC],
  ]);
  const word = new RegExp(`(?<![A-Za-z0-9_])${stated.name}(?![A-Za-z0-9_])`, "u");
  const files = sentFileDiffs(raw).sort(
    (left, right) => Number(right.path === stated.heldIn) - Number(left.path === stated.heldIn),
  );
  const kept: string[] = [];
  let bytes = 0;
  for (const { path, lines } of files) {
    const near = new Set<number>();
    for (const [index, line] of lines.entries())
      if (line.startsWith("-") && !line.startsWith("--- ") && word.test(line))
        for (let at = index - DIFF_CONTEXT_LINES; at <= index + DIFF_CONTEXT_LINES; at += 1)
          if (/^[-+ ]/u.test(lines[at] ?? "") && !/^(?:---|\+\+\+) /u.test(lines[at]!))
            near.add(at);
    if (near.size === 0) continue;
    for (const line of [path, ...[...near].sort((a, b) => a - b).map((at) => lines[at]!)]) {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > MAXIMUM_REMOVAL_BYTES) return kept.join("\n");
      kept.push(line);
    }
  }
  return kept.join("\n");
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
): Promise<{ entry: FreshnessNameRemoval; hash: string; text: string; truncated: boolean }> {
  const { name, heldIn, writtenIn } = stated;
  const range = `${writtenIn}..${currentRevision}`;
  const found = [
    await lastChangeOf(root, name, range, [`:(top,literal)${heldIn}`]),
    await lastChangeOf(root, name, range, SOURCE_PATHSPEC),
  ];
  const removals: FreshnessNameRemoval["removals"] = [];
  for (const change of found)
    if (change !== null && !removals.some((item) => item.commit === change.commit))
      removals.push({ ...change, diff: await removingDiff(root, change.commit, stated) });
  const current = await freshnessBlob(root, currentRevision, heldIn);
  const hash =
    current === null ? (await freshnessDeletedPath(root, heldIn, writtenIn)).hash : sha256(current);
  const textOf = () =>
    [
      heldIn,
      `No source holds ${name} at ${currentRevision}; ${heldIn} held it at ${writtenIn}, which wrote line ${stated.line} of the document.`,
      ...removals.map(({ commit, subject, diff }) => `${commit} ${subject}\n${diff}`),
    ].join("\n");
  let truncated = false;
  while (removals.length > 0 && Buffer.byteLength(textOf()) > maximumBytes) {
    removals.pop();
    truncated = true;
  }
  return { entry: { ...stated, removals }, hash, text: textOf(), truncated };
}
