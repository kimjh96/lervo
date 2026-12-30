// The commit a convergence view starts from: the tree of a commit with the store's knowledge written
// over it, built from plumbing. It writes objects only: no working tree, index, branch, or ref.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitBlobName } from "@lervo/repository-knowledge";

import { viewGit } from "./knowledge-store-view-git.js";

/** How long an object name is in a repository of the SHA-256 object format. */
const SHA256_NAME_LENGTH = 64;

/** A fixed identity and time, so the same tree on the same parent is the same commit everywhere. */
const BASE_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "Lervo",
  GIT_AUTHOR_EMAIL: "lervo@lervo.invalid",
  GIT_COMMITTER_NAME: "Lervo",
  GIT_COMMITTER_EMAIL: "lervo@lervo.invalid",
};

/** The mode of each of `paths` that `commit` holds, such as `100755` for an executable. */
async function committedModes(
  root: string,
  commit: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map();
  return new Map(
    (await viewGit(root, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths], "tree"))
      .toString("utf8")
      .split("\0")
      .flatMap((line) => {
        const match = /^(\d{6}) blob [0-9a-f]{40,64}\t(.+)$/su.exec(line);
        return match === null ? [] : [[match[2]!, match[1]!] as const];
      }),
  );
}

/**
 * Stores `contents` as blobs beside `head` and returns their names, in order. Only what the
 * repository does not hold yet is written, one scratch file each: a base sets about 2,000 files and
 * moves with every store version, and rewriting all of them each time kept macOS's file event
 * service busy (pli_e6d0f53e).
 */
async function writeBlobs(
  root: string,
  head: string,
  scratch: string,
  contents: readonly Uint8Array[],
): Promise<string[]> {
  const format = head.length === SHA256_NAME_LENGTH ? "sha256" : "sha1";
  const names = contents.map((bytes) => gitBlobName(bytes, format));
  const absent = await absentObjects(root, names);
  const files = await Promise.all(
    [...new Map(names.map((name, index) => [name, contents[index]!]))]
      .filter(([name]) => absent.has(name))
      .map(async ([name, bytes]) => {
        const file = join(scratch, name);
        await writeFile(file, bytes);
        return file;
      }),
  );
  if (files.length > 0)
    await viewGit(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], "base", {
      input: `${files.join("\n")}\n`,
    });
  return names;
}

/** Those of `names` the repository holds no object for; a partial clone fetches none to answer. */
async function absentObjects(root: string, names: readonly string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const answers = await viewGit(root, ["cat-file", "--batch-check"], "base", {
    env: { GIT_NO_LAZY_FETCH: "1" },
    input: `${names.join("\n")}\n`,
  });
  return new Set(
    answers
      .toString("utf8")
      .split("\n")
      .filter((answer) => answer.endsWith(" missing"))
      .map((answer) => answer.slice(0, answer.indexOf(" "))),
  );
}

/**
 * The commit whose parent is `head` and whose tree is `head`'s with `entries` applied: bytes for a
 * file, `null` to remove one. The checkout's index is untouched; a temporary index builds the tree.
 * It takes `head`'s date: the same base is then the same commit, and a reader that ages a document
 * by its last commit does not take what the base sets for years old.
 */
export async function writeBaseCommit(
  root: string,
  head: string,
  entries: ReadonlyMap<string, Uint8Array | null>,
): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "lervo-store-view-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    await viewGit(root, ["read-tree", head], "base", { env });
    const written = [...entries].filter(
      (entry): entry is [string, Uint8Array] => entry[1] !== null,
    );
    const names = await writeBlobs(
      root,
      head,
      scratch,
      written.map(([, bytes]) => bytes),
    );
    const zero = "0".repeat(head.length);
    // A file the commit already holds keeps its mode, so an executable stays executable.
    const modes = await committedModes(
      root,
      head,
      written.map(([path]) => path),
    );
    const lines = [
      ...written.map(
        ([path], index) =>
          `${modes.get(path) === "100755" ? "100755" : "100644"} ${names[index]}\t${path}`,
      ),
      ...[...entries].filter(([, bytes]) => bytes === null).map(([path]) => `0 ${zero}\t${path}`),
    ];
    if (lines.length > 0)
      await viewGit(root, ["update-index", "--index-info"], "base", {
        env,
        input: `${lines.join("\n")}\n`,
      });
    const tree = (await viewGit(root, ["write-tree"], "base", { env })).toString("utf8").trim();
    const date = (await viewGit(root, ["show", "--no-patch", "--format=%cI", head], "base"))
      .toString("utf8")
      .trim();
    return (
      await viewGit(
        root,
        ["commit-tree", tree, "-p", head, "-m", "Lervo knowledge store view base"],
        "base",
        { env: { ...BASE_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
      )
    )
      .toString("utf8")
      .trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
