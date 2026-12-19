// Where a terminal session runs and where its evidence belongs. A linked git worktree of a Lervo
// repository, such as an ADE workspace or a developer's extra checkout, runs in its own files but
// records into the repository, as managed runs already do: the worktree's own store has no writer
// contract, no resident, and is deleted with the worktree. The repository is the main checkout Git
// names, when this host's registry lists it or it keeps its event store.
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { isConversationWorkspace, readNewestCheckoutWorkspace } from "@lervo/agent-workforce";
import { gitCoordinates } from "@lervo/project-storage";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { checkoutPathDigests } from "./checkout-path-digests.js";
import { nearestProjectRoot } from "./project-root-search.js";
import { resolveTerminalRepositoryRoot } from "./terminal-repository-root.js";

const GIT_TIMEOUT_MS = 2_000;

/**
 * Why the evidence root is what it is:
 * - `checkout`: a main checkout, which keeps its own evidence;
 * - `linked_worktree`: a linked worktree whose main checkout is a Lervo repository, which records
 *   there: registered on this host, or keeping its event store, such as a repository registered
 *   under another user state directory;
 * - `worker_workspace`: a live worker workspace, whose attachment keeps its evidence local; a
 *   conversation's workspace generation is a `linked_worktree`;
 * - `linked_worktree_unregistered`: the main checkout is neither registered nor keeps an event
 *   store, so the worktree's own store, deleted with it, holds the evidence;
 * - `linked_worktree_unresolved`: Git could not name the main checkout, such as a bare
 *   repository's worktree or a Git failure.
 */
export type TerminalRootsReason =
  | "checkout"
  | "linked_worktree"
  | "worker_workspace"
  | "linked_worktree_unregistered"
  | "linked_worktree_unresolved";

export interface TerminalRoots {
  /** The checkout the session runs in: its files, snapshot, and Git state. */
  readonly executionRoot: string;
  /** The repository its events, queues, and shared state belong to. */
  readonly evidenceRoot: string;
  readonly reason: TerminalRootsReason;
}

/** Git's view of a checkout, every path absolute and real. */
export interface TerminalGitCoordinates {
  readonly topLevel: string;
  readonly gitDirectory: string;
  readonly commonDirectory: string;
}

export interface TerminalRootsPorts {
  gitCoordinates(root: string): Promise<TerminalGitCoordinates | null>;
  /** The real paths of the host's registered repositories. */
  registeredRoots(): Promise<readonly string[]>;
  /** Whether the Lervo project at `root` keeps its event store, which only a run there creates. */
  keepsEvents(root: string): Promise<boolean>;
  /**
   * Whether a live worker workspace claims the checkout at `root`: the checkout's newest record
   * that is not removed. A conversation's generation keeps ADR-0633's two roots, since its
   * session records into the registered repository like any linked worktree's.
   */
  workerCheckout(root: string): Promise<boolean>;
}

async function isDirectory(path: string): Promise<boolean> {
  return lstat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

async function isFile(path: string): Promise<boolean> {
  return lstat(path).then(
    (found) => found.isFile(),
    () => false,
  );
}

async function realOrNull(path: string): Promise<string | null> {
  return realpath(path).catch(() => null);
}

export const defaultTerminalRootsPorts: TerminalRootsPorts = {
  // Found from the checkout's files alone, never from variables that would point Git at another
  // repository; a warm call whose checkout did not change spawns no Git (pli_6c6bca77).
  async gitCoordinates(root) {
    try {
      const git = await gitCoordinates(root, { discovery: "path", timeoutMs: GIT_TIMEOUT_MS });
      if (git === null) return null;
      const real = await Promise.all(
        [git.topLevel, git.gitDirectory, git.commonDirectory].map(realOrNull),
      );
      if (real.some((path) => path === null)) return null;
      return { topLevel: real[0]!, gitDirectory: real[1]!, commonDirectory: real[2]! };
    } catch {
      return null;
    }
  },
  async registeredRoots() {
    const registrations = await listRegisteredRepositories(defaultRepositoryRegistryPath()).catch(
      () => [],
    );
    const roots = await Promise.all(
      registrations.map((registration) => realOrNull(registration.repositoryRoot)),
    );
    return roots.filter((root): root is string => root !== null);
  },
  async keepsEvents(root) {
    const [project, events] = await Promise.all([
      isFile(resolve(root, ".lervo/project.yaml")),
      isFile(resolve(root, ".lervo/data/events.sqlite")),
    ]);
    return project && events;
  },
  async workerCheckout(root) {
    const newest = await readNewestCheckoutWorkspace(root, await checkoutPathDigests(root)).catch(
      () => null,
    );
    return newest !== null && !isConversationWorkspace(newest);
  },
};

/** Whether a relative path leaves the folder it is relative to. */
function escapes(path: string): boolean {
  return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
}

/**
 * Whether a main checkout's project takes a linked worktree's evidence: registered on this host,
 * or keeping its event store. A process without the registry's environment, such as a command run
 * by hand beside an ADE that keeps its own user state, still finds the repository by its store.
 */
async function recordsInto(project: string, ports: TerminalRootsPorts): Promise<boolean> {
  return (await ports.registeredRoots()).includes(project) || ports.keepsEvents(project);
}

/**
 * The roots of a linked worktree that has no `.lervo/project.yaml` of its own: a project whose
 * `.lervo/` the owner never committed, such as a folder added as it is, so its worktrees check out
 * none (pli_9e6e6b8f). Its project is the main checkout's, at the same place below Git's top
 * level, when that project takes the worktree's evidence; null otherwise.
 */
async function uncommittedProjectRoots(
  cwd: string,
  ports: TerminalRootsPorts,
): Promise<TerminalRoots | null> {
  const real = await realOrNull(cwd);
  if (real === null) return null;
  const git = await ports.gitCoordinates(real);
  if (git === null || git.gitDirectory === git.commonDirectory) return null;
  if (basename(git.commonDirectory) !== ".git") return null;
  const inside = relative(git.topLevel, real);
  if (escapes(inside)) return null;
  const mainTop = dirname(git.commonDirectory);
  const project = await nearestProjectRoot(resolve(mainTop, inside)).catch(() => null);
  if (project === null) return null;
  const placement = relative(mainTop, project);
  // A project above the main checkout belongs to another repository.
  if (escapes(placement)) return null;
  if (!(await recordsInto(project, ports))) return null;
  const executionRoot = resolve(git.topLevel, placement);
  // A live worker workspace keeps its evidence local, which needs a project of its own.
  if (await ports.workerCheckout(executionRoot)) return null;
  return { executionRoot, evidenceRoot: project, reason: "linked_worktree" };
}

/** The roots of a terminal session whose working directory is `cwd`. */
export async function resolveTerminalRoots(
  cwd: string,
  ports: TerminalRootsPorts = defaultTerminalRootsPorts,
): Promise<TerminalRoots> {
  let executionRoot: string;
  try {
    executionRoot = await resolveTerminalRepositoryRoot(cwd);
  } catch (error) {
    const uncommitted = await uncommittedProjectRoots(cwd, ports);
    if (uncommitted === null) throw error;
    return uncommitted;
  }
  const local = (reason: TerminalRootsReason): TerminalRoots => ({
    executionRoot,
    evidenceRoot: executionRoot,
    reason,
  });
  // A main checkout keeps `.git` as a directory, so the common case spawns no Git.
  if (await isDirectory(resolve(executionRoot, ".git"))) return local("checkout");
  const git = await ports.gitCoordinates(executionRoot);
  if (git === null) return local("checkout");
  if (git.gitDirectory === git.commonDirectory) return local("checkout");
  // A non-bare repository keeps its shared directory at `<main checkout>/.git`.
  if (basename(git.commonDirectory) !== ".git") return local("linked_worktree_unresolved");
  const realExecution = await realOrNull(executionRoot);
  if (realExecution === null) return local("linked_worktree_unresolved");
  const inside = relative(git.topLevel, realExecution);
  if (escapes(inside)) return local("linked_worktree_unresolved");
  // The Lervo project may sit below the Git top level; the same place in the main checkout.
  const candidate = resolve(dirname(git.commonDirectory), inside);
  if (!(await recordsInto(candidate, ports))) return local("linked_worktree_unregistered");
  if (await ports.workerCheckout(executionRoot)) return local("worker_workspace");
  return { executionRoot, evidenceRoot: candidate, reason: "linked_worktree" };
}

const warnedWorktrees = new Set<string>();

/** Says once per process that a linked worktree keeps evidence that is deleted with it. */
function warnLocalWorktree(roots: TerminalRoots, warn: (line: string) => void): void {
  if (roots.reason !== "linked_worktree_unregistered") return;
  if (warnedWorktrees.has(roots.executionRoot)) return;
  warnedWorktrees.add(roots.executionRoot);
  warn(
    `Lervo records this linked worktree's evidence in its own store, which is deleted with the ` +
      `worktree: its main checkout is not registered on this host and keeps no Lervo store. ` +
      `Register the main checkout with \`lervo repository register --root <path> --write\` to ` +
      `record there.\n`,
  );
}

/**
 * The roots of a CLI command aimed at `root`, its `--root` or working directory. A command run
 * in a linked worktree records into the repository like the worktree's hooks do, and warns on
 * standard error when the worktree must keep its own evidence; hooks stay silent. A path in no
 * initialized project keeps the single root the command always had.
 */
export async function resolveCommandRoots(
  root: string,
  ports: TerminalRootsPorts = defaultTerminalRootsPorts,
  warn: (line: string) => void = (line) => process.stderr.write(line),
): Promise<TerminalRoots> {
  let roots: TerminalRoots;
  try {
    roots = await resolveTerminalRoots(root, ports);
  } catch {
    return { executionRoot: root, evidenceRoot: root, reason: "checkout" };
  }
  warnLocalWorktree(roots, warn);
  return roots;
}
