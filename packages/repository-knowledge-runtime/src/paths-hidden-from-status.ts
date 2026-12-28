import { lstatSync, type Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import { gitIndexPath } from "./repository-head-identity.js";

/** `ls-files -v` tags a `skip-worktree` path `S`, and an `assume-unchanged` path in lower case. */
const HIDDEN_FROM_STATUS = /^[Sa-z]/u;
const SKIPS_WORKING_TREE = /^[Ss]/u;

/**
 * In a sparse checkout Git drops the `skip-worktree` bit of a file that is there, in memory only.
 * With the setting off for one command, it names the bits as the index file holds them.
 */
const LISTING_AS_WRITTEN = ["-c", "core.sparseCheckout=false", "ls-files", "-v", "-z"] as const;

/** The `skip-worktree` paths by folder, so a look can pass over a folder that is not there. */
interface SkippedFolder {
  files: string[];
  folders: Map<string, SkippedFolder>;
}

interface HiddenByIndex {
  digest: string;
  skipped: SkippedFolder;
}

/** The last listing of the index per repository root; the knowledge host runs one resident per repository. */
const kept = new Map<string, HiddenByIndex & { index: string }>();

/**
 * Git writes a new index beside the old one and renames it into place, so every write gives the
 * path another file. Null when the index cannot be observed; its answer is then never kept.
 */
function indexIdentity(root: string): string | null {
  try {
    const stat = lstatSync(gitIndexPath(root), { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  } catch {
    return null;
  }
}

const emptyFolder = (): SkippedFolder => ({ files: [], folders: new Map() });

function skippedByFolder(hidden: readonly string[]): SkippedFolder {
  const top = emptyFolder();
  for (const entry of hidden) {
    if (!SKIPS_WORKING_TREE.test(entry)) continue;
    // An entry is its tag, a space, and the path.
    const names = entry.slice(2).split("/");
    const file = names.pop()!;
    let folder = top;
    for (const name of names) {
      const next = folder.folders.get(name) ?? emptyFolder();
      folder.folders.set(name, next);
      folder = next;
    }
    folder.files.push(file);
  }
  return top;
}

/** The hidden paths as the index holds them, listed again only after a write. */
async function hiddenByIndex(
  root: string,
  git: (args: readonly string[]) => Promise<string>,
): Promise<HiddenByIndex> {
  // Observed before the listing: a write in between leaves an identity the next look replaces.
  const index = indexIdentity(root);
  const last = kept.get(root);
  if (index !== null && last?.index === index) return last;
  const listed = await git(LISTING_AS_WRITTEN);
  const hidden = listed.split("\0").filter((entry) => HIDDEN_FROM_STATUS.test(entry));
  const answer = { digest: sha256(canonicalJson(hidden)), skipped: skippedByFolder(hidden) };
  if (index === null) kept.delete(root);
  else kept.set(root, { index, ...answer });
  return answer;
}

/** What stands at a path, null when nothing does. Any other failure fails the look. */
async function observed(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** File systems differ in letter case and Unicode form; equal here only means worth asking about. */
const folded = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * The `skip-worktree` paths whose file is in the working tree. One listing answers for a whole
 * folder, and nothing is looked for in a folder that is not there.
 */
async function presentPaths(path: string, { files, folders }: SkippedFolder): Promise<string[]> {
  // A folder that cannot be listed can still hold a file, so each name is asked about, and a
  // name that cannot be asked about either fails the look.
  const listed = await readdir(path).then(
    (names) => new Set(names.map(folded)),
    () => null,
  );
  const perhapsThere = (name: string) => listed === null || listed.has(folded(name));
  const present: string[] = [];
  for (const file of files.filter(perhapsThere)) {
    if ((await observed(join(path, file))) !== null) present.push(join(path, file));
  }
  for (const [name, folder] of folders) {
    const below = join(path, name);
    if (perhapsThere(name) && (await observed(below))?.isDirectory())
      present.push(...(await presentPaths(below, folder)));
  }
  return present;
}

/**
 * ADR-1051: a digest of the paths Git was told not to compare with the working tree. A sparse
 * checkout removes and restores files through this bit alone, so neither `status` nor the head
 * shows it. Putting the file of a `skip-worktree` path back, or removing it by hand, writes no
 * index, so the digest also holds which of those files are there.
 */
export async function hiddenFromStatusDigest(
  root: string,
  git: (args: readonly string[]) => Promise<string>,
): Promise<string> {
  const { digest, skipped } = await hiddenByIndex(root, git);
  const none = skipped.files.length === 0 && skipped.folders.size === 0;
  return sha256(canonicalJson([digest, none ? [] : await presentPaths(root, skipped)]));
}
