import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { gitCheckedOutBranchFromFiles } from "@lervo/orchestrator";
import type { WorkstreamSnapshot } from "@lervo/schemas";
import {
  readWorkstreamBranchBindings,
  withWorkstreamBindingsLock,
  WorkstreamBindingsBusyError,
  writeWorkstreamBranchBindings,
  type WorkstreamBranchBindings,
  type WorkstreamConversationBindings,
} from "@lervo/repository-knowledge";

import {
  branchBindingRefusal,
  branchesInUse,
  withBranchBinding,
} from "./workstream-branch-binding-bound.js";
import { conversationBindsWorkstream, ConversationScope } from "./workstream-conversation-scope.js";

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
 * The Git answers a selection needs, each asked at most once per call. The pass before the lock
 * asks them, so the pass under the lock reuses them and holds the lock only to read and write
 * the small selection files.
 */
class CheckoutFacts {
  private defaultBranchAnswer: Promise<string> | undefined;
  private linkedAnswer: Promise<boolean> | undefined;
  private branchesAnswer: Promise<Set<string> | null> | undefined;

  constructor(
    private readonly root: string,
    private readonly branch: string,
  ) {}

  defaultBranch(): Promise<string> {
    return (this.defaultBranchAnswer ??= resolveDefaultBranch(this.root, this.branch));
  }

  linked(): Promise<boolean> {
    return (this.linkedAnswer ??= isLinkedWorktree(this.root));
  }

  readonly branches = (): Promise<Set<string> | null> =>
    (this.branchesAnswer ??= this.defaultBranch().then((name) => branchesInUse(this.root, name)));
}

/** A selection and the binding writes it needs, decided before anything is written. */
interface SelectionPlan {
  selection: WorkstreamBranchSelection;
  branchBindings: WorkstreamBranchBindings | null;
  conversation: { scope: ConversationScope; next: WorkstreamConversationBindings } | null;
}

interface SelectionInput {
  bindingsRoot: string;
  branch: string;
  facts: CheckoutFacts;
  conversationId?: string | null;
  projected: Pick<WorkstreamSnapshot, "workstreamId" | "origin"> | null;
}

/**
 * Whether no branch and no conversation is bound to the workstream. A start whose binding write
 * found the lock busy leaves exactly that: the projection it made in this checkout, bound nowhere.
 */
async function boundNowhere(
  input: SelectionInput,
  bindings: WorkstreamBranchBindings,
  workstreamId: string,
): Promise<boolean> {
  return (
    !Object.values(bindings.bindings).includes(workstreamId) &&
    !(await conversationBindsWorkstream(input.bindingsRoot, workstreamId))
  );
}

async function planSelection(input: SelectionInput): Promise<SelectionPlan> {
  const { branch, projected, facts } = input;
  const conversation = await ConversationScope.open(input.bindingsRoot, input.conversationId);
  let bindings = await readWorkstreamBranchBindings(input.bindingsRoot);
  let branchBindings: WorkstreamBranchBindings | null = null;
  if (bindings === null) {
    if (projected === null && conversation?.workstreamId === undefined)
      return { selection: { kind: "unscoped" }, branchBindings: null, conversation: null };
    const defaultBranch = await facts.defaultBranch();
    const carrier = (await facts.linked()) ? branch : defaultBranch;
    bindings = {
      schemaVersion: 1,
      defaultBranch,
      bindings: projected === null ? {} : { [carrier]: projected.workstreamId },
    };
    branchBindings = bindings;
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
  if (
    workstreamId !== undefined &&
    projected !== null &&
    projected.workstreamId !== workstreamId &&
    projected.origin.kind === "successor" &&
    projected.origin.predecessorWorkstreamId === workstreamId
  )
    // A successor started for this branch's or conversation's settled goal continues it.
    workstreamId = projected.workstreamId;
  if (
    workstreamId === undefined &&
    projected !== null &&
    (await boundNowhere(input, bindings, projected.workstreamId))
  )
    // This checkout started it, and its binding is still to be written.
    workstreamId = projected.workstreamId;
  if (workstreamId === undefined)
    return { selection: { kind: "unbound", branch, bindings }, branchBindings, conversation: null };
  const next = scope?.planBind(workstreamId) ?? null;
  if ((scope === null || !onDefaultBranch) && bindings.bindings[branch] !== workstreamId) {
    const outcome = await withBranchBinding(facts.branches, bindings, branch, workstreamId);
    // A conversation still selects without the mirror, so a full file only skips it. A plain
    // checkout's successor has no other binding and fails closed.
    if (outcome.kind !== "bound" && scope === null) throw branchBindingRefusal(outcome);
    if (outcome.kind === "bound") bindings = branchBindings = outcome.bindings;
  }
  return {
    selection: { kind: "bound", branch, workstreamId, bindings },
    branchBindings,
    conversation: scope === null || next === null ? null : { scope, next },
  };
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
 * branches selects the same workstream. A projection that no branch or conversation is bound to
 * is one this checkout started without its binding, and the checked-out branch continues it.
 *
 * `root` is the checkout whose branch counts. The bindings belong to the repository, so a linked
 * worktree passes its registered repository as `bindingsRoot` and shares them with every checkout.
 *
 * Most calls write nothing and take no lock. One that writes decides again under the bindings
 * lock, since another checkout may have written meanwhile; while that lock stays busy, it answers
 * without writing and a later call writes.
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
  const selection: SelectionInput = {
    bindingsRoot,
    branch,
    facts: new CheckoutFacts(input.root, branch),
    projected: input.projected,
    ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
  };
  const planned = await planSelection(selection);
  if (planned.branchBindings === null && planned.conversation === null) return planned.selection;
  try {
    return await withWorkstreamBindingsLock(bindingsRoot, async () => {
      const current = await planSelection(selection);
      if (current.branchBindings !== null)
        await writeWorkstreamBranchBindings(bindingsRoot, current.branchBindings);
      if (current.conversation !== null)
        await current.conversation.scope.write(current.conversation.next);
      return current.selection;
    });
  } catch (error) {
    if (error instanceof WorkstreamBindingsBusyError) return planned.selection;
    throw error;
  }
}

/**
 * A start waits this long for the bindings lock, several ordinary waits, since it has already
 * recorded its workstream and only a fallback is left if the binding cannot be written.
 */
const START_BINDINGS_WAIT_MS = 10_000;

/**
 * Binds the checked-out branch, and the conversation whose worktree it is, to a workstream it just
 * started; a no-op outside a branch. Throws `WorkstreamBindingsBusyError` when the lock stays
 * busy; the next selection in this checkout binds the projection it left, which no other binding
 * names.
 */
export async function bindCheckedOutBranch(
  root: string,
  workstreamId: string,
  bindingsRoot: string = root,
  conversationId: string | null = null,
): Promise<void> {
  const branch = await observeCheckedOutBranch(root);
  if (branch === null) return;
  const facts = new CheckoutFacts(root, branch);
  const plan = async () => {
    const bindings = (await readWorkstreamBranchBindings(bindingsRoot)) ?? {
      schemaVersion: 1 as const,
      defaultBranch: await facts.defaultBranch(),
      bindings: {},
    };
    return withBranchBinding(facts.branches, bindings, branch, workstreamId);
  };
  // Asks Git before the lock, so the pass under it only reads and writes the files.
  await plan();
  await withWorkstreamBindingsLock(
    bindingsRoot,
    async () => {
      const conversation = await ConversationScope.open(bindingsRoot, conversationId);
      const next = conversation?.planBind(workstreamId) ?? null;
      if (conversation !== null && next !== null) await conversation.write(next);
      const outcome = await plan();
      if (outcome.kind === "bound")
        await writeWorkstreamBranchBindings(bindingsRoot, outcome.bindings);
      // A conversation's own binding still selects this workstream without the branch binding.
      else if (conversation === null) throw branchBindingRefusal(outcome);
    },
    { waitMs: START_BINDINGS_WAIT_MS },
  );
}
