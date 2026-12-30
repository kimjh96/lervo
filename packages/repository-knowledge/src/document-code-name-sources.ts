/**
 * Which code names no source of a commit holds. A source is a tracked file that is no Markdown and
 * that the scanner does not leave out. What an earlier commit showed is kept, so a later one reads
 * only the sources that changed; it reads every source only for a name nothing is known about.
 */

import { visitGitBlobs } from "./document-code-name-blobs.js";
import { existingCommits, residentGit } from "./document-freshness-resident-git.js";

const wordPattern = /[A-Za-z0-9_]+/gu;

/** A tracked regular file and the blob that holds its bytes. */
export interface TrackedBlobs {
  documents: ReadonlyMap<string, string>;
  sources: ReadonlyMap<string, string>;
  /** Every path the commit holds, folders and what `excluded` leaves out included. */
  paths: ReadonlySet<string>;
  /** The links and submodules: the tree does not hold what stands below one. */
  elsewhere: ReadonlySet<string>;
}

/** Adds a path and the folders it stands in. */
function addWithFolders(paths: Set<string>, path: string): void {
  for (let at = path; !paths.has(at); at = at.slice(0, at.lastIndexOf("/"))) {
    paths.add(at);
    if (!at.includes("/")) return;
  }
}

/** The regular files of a commit that `excluded` keeps, Markdown apart from everything else. */
export async function trackedBlobs(
  root: string,
  commit: string,
  excluded: (path: string) => boolean,
): Promise<TrackedBlobs> {
  const documents = new Map<string, string>();
  const sources = new Map<string, string>();
  const paths = new Set<string>();
  const elsewhere = new Set<string>();
  for (const entry of (await residentGit(root, ["ls-tree", "-r", "-z", commit])).split("\0")) {
    if (entry === "") continue;
    const path = entry.slice(entry.indexOf("\t") + 1);
    addWithFolders(paths, path);
    if (/^1[26]0000 /u.test(entry)) elsewhere.add(path);
    const match = /^100\d{3} blob ([a-f0-9]{40,64})\t(.+)$/su.exec(entry);
    if (match === null || excluded(match[2]!)) continue;
    (match[2]!.endsWith(".md") ? documents : sources).set(match[2]!, match[1]!);
  }
  return { documents, sources, paths, elsewhere };
}

/** A source that holds a name, at the bytes that were read. */
export interface CodeNameHolder {
  path: string;
  blob: string;
}

export interface CodeNameSources {
  commit: string;
  holders: ReadonlyMap<string, CodeNameHolder>;
  absent: ReadonlySet<string>;
}

/** Moves each of `names` that one of the sources holds to `holders`. */
async function findHolders(
  root: string,
  sources: readonly CodeNameHolder[],
  names: Set<string>,
  holders: Map<string, CodeNameHolder>,
): Promise<void> {
  if (names.size === 0) return;
  await visitGitBlobs(
    root,
    sources.map((source) => source.blob),
    (index, bytes) => {
      for (const [word] of bytes.toString("latin1").matchAll(wordPattern))
        if (names.delete(word)) holders.set(word, sources[index]!);
      return names.size > 0;
    },
  );
}

/** The sources whose bytes at `commit` differ from the kept commit's, or null when it is gone. */
async function changedSources(
  root: string,
  kept: string,
  commit: string,
  sources: ReadonlyMap<string, string>,
): Promise<CodeNameHolder[] | null> {
  if (!(await existingCommits(root, [kept])).has(kept)) return null;
  const changed = await residentGit(root, [
    ...["diff-tree", "-r", "-z", "--no-renames", "--name-only"],
    ...[kept, commit],
  ]);
  return changed.split("\0").flatMap((path) => {
    const blob = sources.get(path);
    return blob === undefined ? [] : [{ path, blob }];
  });
}

/** Sorts `names` into those a source of `commit` holds, each with one holder, and the others. */
export async function codeNameSources(input: {
  root: string;
  commit: string;
  sources: ReadonlyMap<string, string>;
  names: Iterable<string>;
  kept: CodeNameSources | null;
}): Promise<CodeNameSources> {
  const { root, commit, sources, kept } = input;
  const holders = new Map<string, CodeNameHolder>();
  const sought = new Set<string>();
  for (const name of input.names) {
    const holder = kept?.holders.get(name);
    if (holder !== undefined && sources.get(holder.path) === holder.blob) holders.set(name, holder);
    else sought.add(name);
  }
  if (sought.size === 0) return { commit, holders, absent: sought };
  const changed = kept === null ? null : await changedSources(root, kept.commit, commit, sources);
  if (changed !== null) await findHolders(root, changed, sought, holders);
  // A name the kept commit lacked can only be in what changed since; the others may be anywhere.
  const known = new Set(
    changed === null ? [] : [...sought].filter((name) => kept!.absent.has(name)),
  );
  for (const name of known) sought.delete(name);
  const read = new Set(changed?.map((source) => source.path));
  await findHolders(
    root,
    [...sources].flatMap(([path, blob]) => (read.has(path) ? [] : [{ path, blob }])),
    sought,
    holders,
  );
  return { commit, holders, absent: new Set([...known, ...sought]) };
}
