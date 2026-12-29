// The Git boundary of a convergence view: building its base commit from plumbing, moving the
// linked worktree to it, and listing what convergence changed there. Nothing here writes the
// checkout's working tree, index, or branches; the view has its own worktree, index, and ref.
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { isLervoCheckoutLocal } from "@lervo/project";
import { recordSynchronousGitProcess } from "@lervo/repository-knowledge";

export class KnowledgeStoreViewGitError extends Error {
  readonly code = "knowledge_store_view_git_failed";

  constructor(
    readonly operation: string,
    options?: ErrorOptions,
  ) {
    super(`The knowledge store view's Git ${operation} failed.`, options);
    this.name = "KnowledgeStoreViewGitError";
  }
}

/** A fixed identity and time, so the same tree on the same parent is the same commit everywhere. */
const BASE_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "Lervo",
  GIT_AUTHOR_EMAIL: "lervo@lervo.invalid",
  GIT_COMMITTER_NAME: "Lervo",
  GIT_COMMITTER_EMAIL: "lervo@lervo.invalid",
};

export function viewGit(
  root: string,
  args: string[],
  operation: string,
  options: { env?: NodeJS.ProcessEnv; input?: string; nothingCode?: number } = {},
): Promise<Buffer> {
  recordSynchronousGitProcess(args);
  return new Promise((resolveRun, reject) => {
    // Only a command that reads input gets a stdin pipe; Git may exit before it reads all of it,
    // and the close code, not the pipe, reports the outcome.
    const child = spawn("git", ["-C", root, ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout!.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr!.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) =>
      reject(new KnowledgeStoreViewGitError(operation, { cause: error })),
    );
    child.on("close", (code) => {
      if (code === 0 || (code !== null && code === options.nothingCode))
        resolveRun(Buffer.concat(out));
      else
        reject(
          new KnowledgeStoreViewGitError(operation, {
            cause: new Error(Buffer.concat(err).toString("utf8").trim()),
          }),
        );
    });
    if (options.input !== undefined) {
      child.stdin!.on("error", () => undefined);
      child.stdin!.end(options.input);
    }
  });
}

export async function revision(root: string, ref: string): Promise<string | null> {
  try {
    return (await viewGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], "rev"))
      .toString("utf8")
      .trim();
  } catch {
    return null;
  }
}

export async function treeOf(root: string, commit: string): Promise<string> {
  return (await viewGit(root, ["rev-parse", `${commit}^{tree}`], "tree")).toString("utf8").trim();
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
    const files = await Promise.all(
      written.map(async ([, bytes], index) => {
        const file = join(scratch, `blob-${index}`);
        await writeFile(file, bytes);
        return file;
      }),
    );
    const oids =
      files.length === 0
        ? []
        : (
            await viewGit(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], "base", {
              input: `${files.join("\n")}\n`,
            })
          )
            .toString("utf8")
            .trim()
            .split("\n");
    const zero = "0".repeat(oids[0]?.length ?? 40);
    // A file the commit already holds keeps its mode, so an executable stays executable.
    const modes = await committedModes(
      root,
      head,
      written.map(([path]) => path),
    );
    const lines = [
      ...written.map(
        ([path], index) =>
          `${modes.get(path) === "100755" ? "100755" : "100644"} ${oids[index]}\t${path}`,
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

/** The file paths `commit` holds under `roots`; a root ending in `/` is a directory. */
export async function committedPaths(
  root: string,
  commit: string,
  roots: readonly string[],
): Promise<string[]> {
  if (roots.length === 0) return [];
  return (
    await viewGit(
      root,
      ["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit, "--", ...roots],
      "tree",
    )
  )
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "");
}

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

/** The bytes of each blob, in order. */
async function readBlobs(root: string, blobs: readonly string[]): Promise<Buffer[]> {
  if (blobs.length === 0) return [];
  const output = await viewGit(root, ["cat-file", "--batch"], "blob", {
    input: `${blobs.join("\n")}\n`,
  });
  let offset = 0;
  return blobs.map(() => {
    const newline = output.indexOf(0x0a, offset);
    const size = Number(output.subarray(offset, newline).toString("utf8").split(" ")[2]);
    offset = newline + 1 + size + 1;
    return output.subarray(newline + 1, newline + 1 + size);
  });
}

/** Committed blob bytes of `paths` at `commit`; an absent path is missing from the map. */
export async function committedFiles(
  root: string,
  commit: string,
  paths: readonly string[],
): Promise<Map<string, Buffer>> {
  if (paths.length === 0) return new Map();
  const listing = (
    await viewGit(root, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths], "tree")
  )
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .flatMap((line) => {
      const match = /^\d{6} blob ([0-9a-f]{40,64})\t(.+)$/su.exec(line);
      return match === null ? [] : [{ blob: match[1]!, path: match[2]! }];
    });
  const contents = await readBlobs(
    root,
    listing.map((entry) => entry.blob),
  );
  return new Map(listing.map((entry, index) => [entry.path, contents[index]!]));
}

/** Whether a Markdown file of `commit` holds one of `names`, as plain text. */
export async function committedMention(
  root: string,
  commit: string,
  names: Iterable<string>,
): Promise<boolean> {
  const patterns = [...names].flatMap((name) => ["-e", name]);
  if (patterns.length === 0) return false;
  const files = await viewGit(
    root,
    ["grep", "-l", "-I", "-F", ...patterns, commit, "--", "*.md", "*.mdx"],
    "mention",
    // Git answers 1, and prints nothing, when no file matches.
    { nothingCode: 1 },
  );
  return files.length > 0;
}

/** How many versions of a file are read at once; a caller usually stops within the first few. */
const VERSIONS_READ_AT_ONCE = 16;

/** What a search of a file's versions says; `unknown` when a shallow history ends before the answer. */
export type VersionSearch = "found" | "none" | "unknown";

/**
 * Whether the history `revisions` select shows a version of the file at `path` that `wanted`
 * accepts, newest first, before the first one `end` accepts. A commit that removed the file is a
 * version, `null`.
 */
async function searchVersions(
  root: string,
  revisions: readonly string[],
  path: string,
  wanted: (bytes: Buffer | null) => boolean,
  end: (bytes: Buffer | null) => boolean,
): Promise<VersionSearch> {
  // Asked before the history is read: a fetch that ends in between only makes this answer careful.
  const shallow = await viewGit(root, ["rev-parse", "--is-shallow-repository"], "history");
  const log = await viewGit(
    root,
    [
      ...["log", "-m", "--raw", "--no-abbrev", "--no-renames", "--format="],
      ...[...revisions, "--", `:(literal)${path}`],
    ],
    "history",
  );
  const versions = [
    ...log.toString("utf8").matchAll(/^:\d{6} \d{6} [0-9a-f]+ ([0-9a-f]+) [A-Z]/gmu),
  ].map(([, blob]) => (/^0+$/u.test(blob!) ? null : blob!));
  for (let start = 0; start < versions.length; start += VERSIONS_READ_AT_ONCE) {
    const page = versions.slice(start, start + VERSIONS_READ_AT_ONCE);
    const contents = await readBlobs(
      root,
      page.filter((blob) => blob !== null),
    );
    for (const blob of page) {
      const bytes = blob === null ? null : contents.shift()!;
      if (wanted(bytes)) return "found";
      if (end(bytes)) return "none";
    }
  }
  return shallow.toString("utf8").trim() === "false" ? "none" : "unknown";
}

/** {@link searchVersions} in the history of `commit`. */
export const committedVersion = (
  root: string,
  commit: string,
  path: string,
  wanted: (bytes: Buffer | null) => boolean,
  end: (bytes: Buffer | null) => boolean,
): Promise<VersionSearch> => searchVersions(root, [commit], path, wanted, end);

/**
 * {@link searchVersions} in what the local and remote branches hold and `commit` does not. `except`
 * is a full ref to leave out, or `null`.
 */
export const unmergedVersion = (
  root: string,
  commit: string,
  except: string | null,
  path: string,
  wanted: (bytes: Buffer | null) => boolean,
): Promise<VersionSearch> =>
  searchVersions(
    root,
    [
      // Git takes an exclusion for the next pattern only.
      ...["refs/heads", "refs/remotes"].flatMap((refs) => [
        ...(except === null ? [] : [`--exclude=${except}`]),
        `--glob=${refs}`,
      ]),
      `^${commit}`,
    ],
    path,
    wanted,
    () => false,
  );

/**
 * The tree the view's working tree holds now, committed or not, untracked files Git does not ignore
 * included. A copy of the view's index keeps its stat cache and its times, so unchanged files are
 * not hashed again and recent ones still are; the view's own index is untouched.
 */
export async function viewWorkingTree(viewRoot: string): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), "lervo-store-view-tree-"));
  try {
    const index = join(scratch, "index");
    const own = (await viewGit(viewRoot, ["rev-parse", "--git-path", "index"], "tree"))
      .toString("utf8")
      .trim();
    const source = isAbsolute(own) ? own : join(viewRoot, own);
    const copied = await copyFile(source, index).then(
      () => true,
      () => false,
    );
    // Git trusts a cached stat only for entries older than the index file itself, and checks the
    // rest by content. The copy keeps the original's times, or a file written in the same second
    // as the view's index would read as unchanged.
    if (copied) {
      const times = await stat(source);
      await utimes(index, times.atime, times.mtime);
    }
    const env = { GIT_INDEX_FILE: index };
    await viewGit(viewRoot, ["add", "-A", "--", "."], "tree", { env });
    return (await viewGit(viewRoot, ["write-tree"], "tree", { env })).toString("utf8").trim();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Paths whose bytes in the view's working tree differ from `base`, committed or not, untracked
 * files included. One checkout's own files, such as convergence's state and the delegation copied
 * into the view, are never a change, also where the repository's `.lervo/.gitignore` is older than
 * one of them or missing.
 */
export async function viewChangedPaths(viewRoot: string, base: string): Promise<string[]> {
  const tree = await viewWorkingTree(viewRoot);
  return (
    await viewGit(
      viewRoot,
      ["diff-tree", "-r", "--name-only", "-z", "--no-renames", base, tree],
      "diff",
    )
  )
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "" && !isLervoCheckoutLocal(path))
    .sort();
}
