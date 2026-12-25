// The copy of a workspace's uncommitted changes that retiring keeps when its owner removes the
// workspace with them (Lervo ADE sessions, "Retiring a workspace"). Each copy is one commit under
// `refs/lervo/retired-changes/<workspace ID>`, parented on the workspace's HEAD, so
// `git worktree add --detach <path> <ref>` brings the changes back, and `workspace.restore` puts them
// back as uncommitted changes in a new workspace. The copies are bounded:
// retiring prunes any older than 14 days and all but the newest 10, never the one it just wrote,
// and Git's own garbage collection then drops their objects. Lervo pushes only branches, so the
// copies stay in the repository's local refs.
import { execFile, spawn } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export const RETIRED_CHANGES_PREFIX = "refs/lervo/retired-changes/";
/** How many copies a repository keeps, newest first. */
export const RETIRED_CHANGES_KEPT = 10;
/** How long a copy lasts. */
export const RETIRED_CHANGES_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;

/** Lervo's own state in a checkout, which the copy leaves out as the changed paths do. */
const LERVO_STATE = [".lervo/state", ".lervo/data", ".lervo/run"];

/** The identity of the copy's commit, so a host without a Git identity can still keep one. */
const IDENTITY = {
  GIT_AUTHOR_NAME: "Lervo",
  GIT_AUTHOR_EMAIL: "lervo@localhost",
  GIT_COMMITTER_NAME: "Lervo",
  GIT_COMMITTER_EMAIL: "lervo@localhost",
};

/** Output past this fails a Git call; listings that grow with the repository stream instead. */
const MAXIMUM_OUTPUT_BYTES = 16 * 1024 * 1024;

/** No inherited Git variable points a call at another repository or index. */
function gitEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  return { ...inherited, GIT_OPTIONAL_LOCKS: "0", ...extra };
}

async function git(
  directory: string,
  arguments_: readonly string[],
  environment: Record<string, string> = {},
): Promise<string> {
  return (await output(directory, arguments_, environment)).trim();
}

async function output(
  directory: string,
  arguments_: readonly string[],
  environment: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await execute("git", ["-C", directory, ...arguments_], {
    encoding: "utf8",
    env: gitEnvironment(environment),
    maxBuffer: MAXIMUM_OUTPUT_BYTES,
  });
  return stdout;
}

/**
 * A nested repository or submodule with work of its own: a copy holds only its gitlink, never its
 * objects or uncommitted files, so removing the worktree would lose that work.
 */
export class NestedRepositoryChanges extends Error {
  constructor(readonly paths: readonly string[]) {
    super(`Nested repositories hold work a copy cannot keep: ${paths.join(", ")}`);
  }
}

/**
 * The gitlinks of a tree, by path. The listing streams and keeps only gitlinks, because a whole
 * repository's tree runs to megabytes, past any buffer a single call would hold.
 */
function gitlinks(directory: string, treeish: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", directory, "ls-tree", "-r", "-z", treeish], {
      env: gitEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const links = new Map<string, string>();
    let partial = "";
    let failure = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const records = (partial + chunk).split("\0");
      partial = records.pop() ?? "";
      for (const record of records) {
        const match = /^160000 commit ([0-9a-f]+)\t(.+)$/su.exec(record);
        if (match !== null) links.set(match[2]!, match[1]!);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      failure = (failure + chunk).slice(0, 2000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(links)
        : reject(new Error(failure.trim() || `git ls-tree exited with ${String(code)}`)),
    );
  });
}

/**
 * The nested repositories whose work the copy would lose: a gitlink the workspace's HEAD lacks or
 * records at another commit, such as an embedded repository or a submodule moved to new commits,
 * and a submodule with uncommitted changes of its own.
 */
async function nestedWork(worktree: string, tree: string): Promise<string[]> {
  const kept = await gitlinks(worktree, tree);
  if (kept.size === 0) return [];
  const head = await gitlinks(worktree, "HEAD");
  const lost: string[] = [];
  for (const [path, commit] of kept) {
    if (head.get(path) !== commit) lost.push(path);
    else if ((await git(join(worktree, path), ["status", "--porcelain"]).catch(() => "")) !== "")
      lost.push(path);
  }
  return lost;
}

/** A kept copy: its ref, and the command that brings the changes back where they were. */
export interface KeptChanges {
  readonly ref: string;
  readonly restore: string;
}

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** Runs a Git command on exactly the paths of a NUL-separated list, however many they are. */
async function onPaths(
  worktree: string,
  scratch: string,
  arguments_: readonly string[],
  paths: string,
  index: Record<string, string>,
): Promise<void> {
  const list = join(scratch, "paths");
  await writeFile(list, paths);
  await git(worktree, [...arguments_, `--pathspec-from-file=${list}`, "--pathspec-file-nul"], {
    ...index,
    GIT_LITERAL_PATHSPECS: "1",
  });
}

/**
 * The tree of what the worktree's index holds, read from a copy of it. A path in conflict counts as
 * `HEAD` has it, since no tree can hold its sides.
 */
async function stagedTree(worktree: string, scratch: string): Promise<string> {
  const copy = join(scratch, "staged");
  const index = { GIT_INDEX_FILE: copy };
  const own = await git(worktree, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  await copyFile(own, copy);
  const conflicts = (await output(worktree, ["ls-files", "--unmerged", "-z"], index))
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  if (conflicts.length > 0)
    await onPaths(worktree, scratch, ["reset", "--quiet"], conflicts.join("\0"), index);
  return git(worktree, ["write-tree"], index);
}

/** The paths the index only announces (`git add --intent-to-add`), which its tree leaves out. */
const announced = (worktree: string) =>
  output(worktree, ["diff-files", "--name-only", "--diff-filter=A", "-z"]);

const commitTree = (worktree: string, tree: string, parents: readonly string[], message: string) =>
  git(
    worktree,
    ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", message],
    IDENTITY,
  );

/**
 * Commits the worktree's files as they are, except Lervo's own state, and points the workspace's
 * ref at it: every file the index holds, also one Git ignores, and the untracked files Git does not
 * ignore. Staged content that differs from both `HEAD` and the files is a second parent. Separate
 * indexes do the work, so the worktree's own never changes.
 */
export async function keepRetiredChanges(
  root: string,
  worktree: string,
  workspaceId: string,
  now: Date = new Date(),
): Promise<KeptChanges> {
  const scratch = await mkdtemp(join(tmpdir(), "lervo-retire-"));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    const staged = await stagedTree(worktree, scratch);
    // From a tree and not a copied index, so Git reads every file and trusts no recorded time.
    await git(worktree, ["read-tree", staged], index);
    await git(worktree, ["add", "--all"], index);
    const intended = await announced(worktree);
    if (intended !== "") await onPaths(worktree, scratch, ["add", "--force"], intended, index);
    // Taken out after adding, since a pathspec that names an ignored path fails `git add`.
    await git(
      worktree,
      ["rm", "-r", "--cached", "--quiet", "--ignore-unmatch", "--", ...LERVO_STATE],
      index,
    );
    const tree = await git(worktree, ["write-tree"], index);
    const nested = await nestedWork(worktree, tree);
    if (nested.length > 0) throw new NestedRepositoryChanges(nested);
    const parents = ["HEAD"];
    if (staged !== tree && staged !== (await git(worktree, ["rev-parse", "HEAD^{tree}"])))
      parents.push(
        await commitTree(worktree, staged, ["HEAD"], `Staged changes of ${workspaceId}`),
      );
    const commit = await commitTree(
      worktree,
      tree,
      parents,
      `Uncommitted changes of ${workspaceId}`,
    );
    const ref = `${RETIRED_CHANGES_PREFIX}${workspaceId}`;
    await git(root, ["update-ref", ref, commit]);
    await pruneRetiredChanges(root, now, ref);
    return {
      ref,
      restore: `git -C ${quoted(root)} worktree add --detach ${quoted(worktree)} ${ref}`,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The copies to delete: older than the lifetime, or the oldest beyond the newest kept, by commit
 * time. `keep`, the copy just written, counts among the newest and is never deleted.
 */
export function expiredRetiredChanges(
  copies: readonly { ref: string; committedAtMs: number }[],
  now: Date,
  keep?: string,
): string[] {
  const newest = [...copies].sort(
    (a, b) => Number(b.ref === keep) - Number(a.ref === keep) || b.committedAtMs - a.committedAtMs,
  );
  return newest
    .filter(
      (copy, rank) =>
        copy.ref !== keep &&
        (rank >= RETIRED_CHANGES_KEPT ||
          now.getTime() - copy.committedAtMs > RETIRED_CHANGES_LIFETIME_MS),
    )
    .map((copy) => copy.ref);
}

/** Deletes the copies past their bound, never `keep`. */
export async function pruneRetiredChanges(
  root: string,
  now: Date = new Date(),
  keep?: string,
): Promise<void> {
  const listed = await git(root, [
    "for-each-ref",
    "--format=%(refname) %(committerdate:unix)",
    RETIRED_CHANGES_PREFIX,
  ]);
  const copies = listed
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [ref, seconds] = line.split(" ");
      return { ref: ref!, committedAtMs: Number(seconds) * 1000 };
    });
  for (const ref of expiredRetiredChanges(copies, now, keep))
    await git(root, ["update-ref", "-d", ref]);
}

/** What a retired workspace's ref holds: its kept commit and that commit's parent, or why not. */
export type RetiredChanges =
  | { readonly status: "kept"; readonly commit: string; readonly parent: string }
  | { readonly status: "missing" }
  | { readonly status: "unreadable" };

/**
 * Reads the copy kept for `workspaceId`: `missing` when no ref names it, as after pruning, and
 * `unreadable` when the ref is not a commit or its parent, the workspace's last commit, is gone.
 */
export async function readRetiredChanges(
  root: string,
  workspaceId: string,
): Promise<RetiredChanges> {
  const ref = `${RETIRED_CHANGES_PREFIX}${workspaceId}`;
  const commit = await git(root, ["rev-parse", "--verify", "--quiet", ref]).catch(() => "");
  if (commit === "") return { status: "missing" };
  if ((await git(root, ["cat-file", "-t", commit]).catch(() => "")) !== "commit")
    return { status: "unreadable" };
  const parent = await git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${commit}^1^{commit}`,
  ]).catch(() => "");
  return parent === "" ? { status: "unreadable" } : { status: "kept", commit, parent };
}

/**
 * Puts a kept commit's tree back in a worktree checked out at its parent, as uncommitted changes:
 * the index stays at `HEAD`, so changed files show as changed, new files as untracked, and removed
 * files as deleted. Lervo's own state, which the copy left out, stays as the worktree has it.
 */
export async function restoreRetiredChanges(worktree: string, commit: string): Promise<void> {
  await git(worktree, [
    "restore",
    `--source=${commit}`,
    "--worktree",
    "--",
    ":/",
    ...LERVO_STATE.map((path) => `:(top,exclude)${path}`),
  ]).catch((error: unknown) => {
    throw new RetiredChangesNotRestored(error instanceof Error ? error.message : String(error));
  });
}

/** Git could not put a kept tree back; its `code` is the cause a failed start reports. */
export class RetiredChangesNotRestored extends Error {
  static readonly code = "retired_changes_not_restored";
  readonly code = RetiredChangesNotRestored.code;
}
