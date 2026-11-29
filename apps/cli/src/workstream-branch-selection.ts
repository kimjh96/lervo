import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { gitCheckedOutBranchFromFiles } from "@lervo/orchestrator";
import type { WorkstreamSnapshot } from "@lervo/schemas";
import {
  conversationWorkstream,
  readWorkstreamBranchBindings,
  readWorkstreamConversationBindings,
  withConversationBinding,
  writeWorkstreamBranchBindings,
  writeWorkstreamConversationBindings,
  type WorkstreamBranchBindings,
  type WorkstreamConversationBindings,
} from "@lervo/repository-knowledge";

const execute = promisify(execFile);

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      timeout: 5_000,
      maxBuffer: 4096,
    });
    const value = stdout.trim();
    return value.length === 0 ? null : value;
  } catch {
    return null;
  }
}

/**
 * The checked-out branch; null outside Git or on a detached HEAD. Read from Git's files when they
 * name it plainly, which spares each prompt a `git` process.
 */
export async function observeCheckedOutBranch(root: string): Promise<string | null> {
  const fromFiles = await gitCheckedOutBranchFromFiles(root);
  if (fromFiles !== undefined) return fromFiles;
  return git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
}

/**
 * Whether `root` is a linked worktree: its Git directory is not the repository's common one. Its
 * projection was made there, for its own branch, never for the repository's default branch.
 */
async function isLinkedWorktree(root: string): Promise<boolean> {
  const directories = await git(root, ["rev-parse", "--git-dir", "--git-common-dir"]);
  if (directories === null) return false;
  const [gitDirectory, commonDirectory] = directories.split("\n");
  return gitDirectory !== undefined && gitDirectory !== commonDirectory;
}

/** The branch that carries the repository-wide workstream: the remote default, else main/master. */
export async function resolveDefaultBranch(root: string, checkedOut: string): Promise<string> {
  const remote = await git(root, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (remote !== null && remote.startsWith("origin/")) return remote.slice("origin/".length);
  for (const candidate of ["main", "master"])
    if ((await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`])) !== null)
      return candidate;
  return checkedOut;
}

export type WorkstreamBranchSelection =
  /** Outside Git, on a detached HEAD, or before any workstream: the single-projection behavior. */
  | { kind: "unscoped" }
  | { kind: "bound"; branch: string; workstreamId: string; bindings: WorkstreamBranchBindings }
  | { kind: "unbound"; branch: string; bindings: WorkstreamBranchBindings };

/**
 * A conversation worktree's own binding, read so that any failure leaves selection to the branch:
 * the file is a local convenience, and an unreadable one is neither guessed at nor overwritten.
 */
class ConversationScope {
  private constructor(
    private readonly bindingsRoot: string,
    readonly conversationId: string,
    private bindings: WorkstreamConversationBindings | null,
  ) {}

  static async open(
    bindingsRoot: string,
    conversationId: string | null | undefined,
  ): Promise<ConversationScope | null> {
    if (conversationId === null || conversationId === undefined) return null;
    try {
      const bindings = await readWorkstreamConversationBindings(bindingsRoot);
      return new ConversationScope(bindingsRoot, conversationId, bindings);
    } catch {
      return null;
    }
  }

  get workstreamId(): string | undefined {
    return conversationWorkstream(this.bindings, this.conversationId);
  }

  async bind(workstreamId: string): Promise<void> {
    if (this.workstreamId === workstreamId) return;
    const next = withConversationBinding(this.bindings, {
      conversationId: this.conversationId,
      workstreamId,
    });
    try {
      await writeWorkstreamConversationBindings(this.bindingsRoot, next);
      this.bindings = next;
    } catch {
      // The branch binding still selects; the conversation re-binds from it on a later call.
    }
  }
}

function withBranchBinding(
  bindings: WorkstreamBranchBindings,
  branch: string,
  workstreamId: string,
): WorkstreamBranchBindings {
  return { ...bindings, bindings: { ...bindings.bindings, [branch]: workstreamId } };
}

/**
 * Resolves which workstream the checkout continues. The first call in a repository that already has
 * a workstream binds it to the default branch, where it continues as the repository-wide
 * workstream; every other branch starts its own. In a linked worktree the first call binds the
 * worktree's own branch instead: binding its workstream to the default branch would leave the
 * branch unbound and clear the projection it was made with.
 *
 * A conversation worktree, named by `conversationId`, continues its conversation's workstream on
 * every branch it checks out. Its first call binds the conversation to its branch's workstream,
 * and each call binds the checked-out branch to the conversation's, so a reader that knows only
 * branches selects the same workstream.
 *
 * `root` is the checkout whose branch counts. The bindings belong to the repository, so a linked
 * worktree passes its registered repository as `bindingsRoot` and shares them with every checkout.
 */
export async function selectBranchWorkstream(input: {
  root: string;
  bindingsRoot?: string;
  conversationId?: string | null;
  projected: Pick<WorkstreamSnapshot, "workstreamId" | "origin"> | null;
}): Promise<WorkstreamBranchSelection> {
  const bindingsRoot = input.bindingsRoot ?? input.root;
  const branch = await observeCheckedOutBranch(input.root);
  if (branch === null) return { kind: "unscoped" };
  const conversation = await ConversationScope.open(bindingsRoot, input.conversationId);
  let bindings = await readWorkstreamBranchBindings(bindingsRoot);
  if (bindings === null) {
    if (input.projected === null && conversation?.workstreamId === undefined)
      return { kind: "unscoped" };
    const defaultBranch = await resolveDefaultBranch(input.root, branch);
    const carrier = (await isLinkedWorktree(input.root)) ? branch : defaultBranch;
    bindings = {
      schemaVersion: 1,
      defaultBranch,
      bindings: input.projected === null ? {} : { [carrier]: input.projected.workstreamId },
    };
    await writeWorkstreamBranchBindings(bindingsRoot, bindings);
  }
  // The default branch carries the repository-wide workstream that Hub replication publishes. A
  // conversation that checks it out still continues its own workstream there, but never adopts the
  // repository-wide one or moves its binding.
  const onDefaultBranch = branch === bindings.defaultBranch;
  const scope =
    conversation !== null && (!onDefaultBranch || conversation.workstreamId !== undefined)
      ? conversation
      : null;
  let workstreamId = scope?.workstreamId ?? bindings.bindings[branch];
  const projected = input.projected;
  if (
    workstreamId !== undefined &&
    projected !== null &&
    projected.workstreamId !== workstreamId &&
    projected.origin.kind === "successor" &&
    projected.origin.predecessorWorkstreamId === workstreamId
  )
    // A successor started for this branch's or conversation's settled goal continues it.
    workstreamId = projected.workstreamId;
  if (workstreamId === undefined) return { kind: "unbound", branch, bindings };
  await scope?.bind(workstreamId);
  if ((scope === null || !onDefaultBranch) && bindings.bindings[branch] !== workstreamId) {
    bindings = withBranchBinding(bindings, branch, workstreamId);
    await writeWorkstreamBranchBindings(bindingsRoot, bindings);
  }
  return { kind: "bound", branch, workstreamId, bindings };
}

/**
 * Binds the checked-out branch, and the conversation whose worktree it is, to a workstream it just
 * started; a no-op outside a branch.
 */
export async function bindCheckedOutBranch(
  root: string,
  workstreamId: string,
  bindingsRoot: string = root,
  conversationId: string | null = null,
): Promise<void> {
  const branch = await observeCheckedOutBranch(root);
  if (branch === null) return;
  const bindings = (await readWorkstreamBranchBindings(bindingsRoot)) ?? {
    schemaVersion: 1 as const,
    defaultBranch: await resolveDefaultBranch(root, branch),
    bindings: {},
  };
  await writeWorkstreamBranchBindings(
    bindingsRoot,
    withBranchBinding(bindings, branch, workstreamId),
  );
  await (await ConversationScope.open(bindingsRoot, conversationId))?.bind(workstreamId);
}
