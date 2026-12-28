/**
 * Whether a name that no source holds now was a name of the sources when its line was written. A
 * document that states a name the sources never held means something else by it, such as another
 * system's field or a design not built yet, and it is not stale for that.
 */

import { readFile } from "node:fs/promises";

import type { DocumentCodeNameMention } from "./document-named-identifiers.js";
import { residentGit } from "./document-freshness-resident-git.js";
import { sha256 } from "./integrity.js";

/**
 * `removed`: the sources held the name at `writtenIn`, the commit that wrote `line`; `heldIn` is
 * one that did, and `line` the first such line of the committed document. `never`: they did not for
 * any line. `undated`: no line is known to be `removed`, and Git does not tell which commit wrote
 * one of them, because Lervo's own commit or a shallow clone's first commit stands in its place.
 */
export type CodeNameVerdict =
  | { verdict: "removed"; line: number; writtenIn: string; heldIn: string }
  | { verdict: "never" | "undated" };

const blamedLine = /^([a-f0-9]{40,64}) \d+ (\d+)(?: \d+)?$/u;

/** The commit that wrote each of the lines, and those of the commits that have no parent here. */
async function writingCommits(input: {
  root: string;
  commit: string;
  assembledCommit: string | null;
  path: string;
  lines: readonly number[];
}): Promise<{ byLine: Map<number, string>; boundaries: Set<string> }> {
  const output = await residentGit(input.root, [
    ...["blame", "-w", "-M", "--porcelain"],
    ...(input.assembledCommit === null ? [] : ["--ignore-rev", input.assembledCommit]),
    ...[...new Set(input.lines)].flatMap((line) => ["-L", `${line},${line}`]),
    ...[input.commit, "--", input.path],
  ]);
  const byLine = new Map<number, string>();
  const boundaries = new Set<string>();
  let current = "";
  for (const text of output.split("\n")) {
    const match = blamedLine.exec(text);
    if (match !== null) {
      current = match[1]!;
      byLine.set(Number(match[2]), current);
    } else if (text === "boundary") boundaries.add(current);
  }
  return { byLine, boundaries };
}

/** For each name the sources of a commit held, the first of their paths in order. */
async function sourcesHolding(
  root: string,
  commit: string,
  names: readonly string[],
  isSource: (path: string) => boolean,
): Promise<Map<string, string>> {
  const output = await residentGit(root, [
    ...["grep", "-I", "-z", "-o", "-w", "-F", "--full-name"],
    ...names.flatMap((name) => ["-e", name]),
    ...[commit, "--", ":(top,exclude)*.md"],
  ]).catch((error: unknown) => {
    // Git answers 1 when nothing matched.
    if ((error as { code?: unknown }).code === 1) return "";
    throw error;
  });
  const holding = new Map<string, string>();
  for (const line of output.split("\n")) {
    const end = line.indexOf("\0");
    if (end < 0) continue;
    const path = line.slice(commit.length + 1, end);
    const name = line.slice(end + 1);
    const first = holding.get(name);
    if ((first === undefined || path < first) && isSource(path)) holding.set(name, path);
  }
  return holding;
}

export async function shallowRepository(root: string): Promise<boolean> {
  return (await residentGit(root, ["rev-parse", "--is-shallow-repository"])).trim() === "true";
}

/** Where a shallow history is cut, as a hash of the commits Git lists for it; null when whole. */
export async function historyCut(root: string): Promise<string | null> {
  if (!(await shallowRepository(root))) return null;
  const args = ["rev-parse", "--path-format=absolute", "--git-path", "shallow"];
  return sha256(await readFile((await residentGit(root, args)).trimEnd()));
}

/** The verdict on each of a document's mentions, by name, over every line that states it. */
export async function codeNameVerdicts(input: {
  root: string;
  commit: string;
  /** The commit Lervo assembled for a knowledge store view; it wrote no line itself. */
  assembledCommit: string | null;
  /** Whether the history was cut before anything was read. */
  shallow: boolean;
  path: string;
  mentions: readonly DocumentCodeNameMention[];
  isSource: (path: string) => boolean;
}): Promise<Map<string, CodeNameVerdict>> {
  const { byLine, boundaries } = await writingCommits({
    ...input,
    lines: input.mentions.flatMap((mention) => mention.lines),
  });
  /** For each commit, the names whose lines it wrote, each at the first of those lines. */
  const byCommit = new Map<string, Map<string, number>>();
  const verdicts = new Map<string, CodeNameVerdict>();
  for (const { name, lines } of input.mentions) {
    verdicts.set(name, { verdict: "never" });
    for (const line of lines) {
      const commit = byLine.get(line);
      if (commit === undefined || commit === input.assembledCommit)
        verdicts.set(name, { verdict: "undated" });
      else {
        const names = byCommit.get(commit) ?? new Map<string, number>();
        if (!names.has(name)) names.set(name, line);
        byCommit.set(commit, names);
      }
    }
  }
  for (const [commit, names] of byCommit) {
    const holding = await sourcesHolding(input.root, commit, [...names.keys()], input.isSource);
    // A fetch may cut the history, or complete it, while it is read: only a commit without parents
    // in a history that was whole before and after is known to be the first.
    const cut =
      [...names.keys()].some((name) => !holding.has(name)) &&
      boundaries.has(commit) &&
      (input.shallow || (await shallowRepository(input.root)));
    for (const [name, line] of names) {
      const heldIn = holding.get(name);
      const known = verdicts.get(name)!;
      if (heldIn !== undefined) {
        if (known.verdict !== "removed" || line < known.line)
          verdicts.set(name, { verdict: "removed", line, writtenIn: commit, heldIn });
      } else if (cut && known.verdict === "never") verdicts.set(name, { verdict: "undated" });
    }
  }
  return verdicts;
}
