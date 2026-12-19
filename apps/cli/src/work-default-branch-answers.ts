// Git's answers whether a ref of the default branch holds a commit, kept while that ref's tip stays
// where it was. `merge-base --is-ancestor <commit> <ref>` depends on the commit, the commit the ref
// names, and the history Git can walk from it. A moved tip drops what was kept. Replace refs, the
// shallow boundary, and grafts can each add or take a parent away under the same tip (Orin, #1827):
// deepening a shallow clone turns a `not held` at its boundary into `held`. So any change to them
// drops every answer of the repository, and under the same tip and history both `held` and `not
// held` stand. The work room asks this for the same commits at every look: on 2026-12-19, 12
// commits ~/Lervo/lervo asked about were not on main, asked again of 2 refs in about 0.7 s of every
// look though main had not moved (pli_48ffcee4). An answer Git could not give is asked again.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { runGit } from "./workspace-base-git.js";

/** How many answers one ref keeps at most; past it, the oldest go first. */
export const DEFAULT_BRANCH_ANSWERS_KEPT = 1024;

interface RefAnswers {
  readonly tip: string;
  /** Whether Git said the tip holds each commit, in the order the answers came. */
  readonly answers: Map<string, boolean>;
}

interface RootAnswers {
  /** The replace refs, the shallow boundary, and the grafts, as one digest. */
  readonly history: string;
  readonly refs: Map<string, RefAnswers>;
}

/** What one reading of a repository's refs knows and keeps. */
export interface RefAnswersAt {
  /**
   * The history digest and the tip of each ref this reading found, as one string: whatever Git
   * answers of the default branch's history is the same for two readings with the same state.
   */
  readonly state: string;
  /** The commit the ref named when it was read; undefined when it is not there. */
  tip(ref: string): string | undefined;
  /** Whether Git said this ref's tip holds the commit; undefined when that must be asked. */
  known(ref: string, commit: string): boolean | undefined;
  /** Keeps Git's answer; null, which says Git could not tell, is asked again. */
  keep(ref: string, commit: string, answer: boolean | null): void;
}

export class DefaultBranchAnswers {
  readonly #byRoot = new Map<string, RootAnswers>();
  /** Where each repository keeps its shallow boundary and grafts, asked of Git once. */
  readonly #historyFiles = new Map<string, readonly string[]>();

  /**
   * Reads where the refs and the replace refs point now, with one Git call, and the shallow and
   * graft files, and drops the answers of each ref that moved or is gone, or all of them when the
   * history changed; null when Git or the files cannot be read, and nothing is known or kept.
   */
  async at(root: string, refs: readonly string[]): Promise<RefAnswersAt | null> {
    const [read, files] = await Promise.all([refTips(root, refs), this.#filesOf(root)]);
    const history =
      read === null || files === null ? null : await historyDigest(read.replaced, files);
    if (read === null || history === null) {
      this.#byRoot.delete(root);
      this.#historyFiles.delete(root);
      return null;
    }
    const before = this.#byRoot.get(root);
    const kept = before?.history === history ? before.refs : new Map<string, RefAnswers>();
    for (const [ref, answers] of kept) if (read.tips.get(ref) !== answers.tip) kept.delete(ref);
    for (const [ref, tip] of read.tips)
      if (!kept.has(ref)) kept.set(ref, { tip, answers: new Map() });
    this.#byRoot.set(root, { history, refs: kept });
    // This reading's tips: a later reading that drops one leaves this reading's answers apart.
    const reading = new Map(kept);
    const tips = [...reading].map(([ref, { tip }]) => `${ref} ${tip}`).sort();
    return {
      state: [history, ...tips].join("\n"),
      tip: (ref) => reading.get(ref)?.tip,
      known: (ref, commit) => reading.get(ref)?.answers.get(commit),
      keep: (ref, commit, answer) => {
        const answers = reading.get(ref)?.answers;
        if (answers === undefined || answer === null) return;
        answers.set(commit, answer);
        if (answers.size > DEFAULT_BRANCH_ANSWERS_KEPT)
          answers.delete(answers.keys().next().value!);
      },
    };
  }

  async #filesOf(root: string): Promise<readonly string[] | null> {
    const known = this.#historyFiles.get(root);
    if (known !== undefined) return known;
    const out = await runGit(root, [
      "rev-parse",
      ...HISTORY_FILES.flatMap((file) => ["--git-path", file]),
    ]).catch(() => null);
    const files = out
      ?.split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((path) => resolve(root, path));
    if (files?.length !== HISTORY_FILES.length) return null;
    this.#historyFiles.set(root, files);
    return files;
  }
}

/** The files besides replace refs that change which parents Git walks: `shallow` and `info/grafts`. */
const HISTORY_FILES = ["shallow", "info/grafts"] as const;

/** The replace refs and each history file's bytes, as one digest; null when a file cannot be read. */
async function historyDigest(replaced: string, files: readonly string[]): Promise<string | null> {
  const contents = await Promise.all(
    files.map((file) =>
      readFile(file).catch((error: NodeJS.ErrnoException) =>
        error.code === "ENOENT" ? null : Promise.reject(error),
      ),
    ),
  ).catch(() => undefined);
  if (contents === undefined) return null;
  const hash = createHash("sha256").update(replaced);
  // An absent file and an empty one stay apart.
  for (const content of contents)
    hash.update(content === null ? "\0absent" : `\0${content.length}\0`).update(content ?? "");
  return hash.digest("hex");
}

const REPLACE_REFS = "refs/replace/";

/**
 * The commit each ref that is there names, and the replace refs with theirs as one string; null
 * when Git could not read them.
 */
async function refTips(
  root: string,
  refs: readonly string[],
): Promise<{ tips: Map<string, string>; replaced: string } | null> {
  const out = await runGit(root, [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    ...refs,
    REPLACE_REFS,
  ]).catch(() => null);
  if (out === null) return null;
  const tips = new Map<string, string>();
  const replaced: string[] = [];
  for (const line of out.split("\n")) {
    const [ref, tip] = line.trim().split(" ");
    if (ref === undefined || tip === undefined) continue;
    if (refs.includes(ref)) tips.set(ref, tip);
    else if (ref.startsWith(REPLACE_REFS)) replaced.push(`${ref} ${tip}`);
  }
  return { tips, replaced: replaced.sort().join("\n") };
}
