import { resolve } from "node:path";

import { isConversationWorkspace, readNewestCheckoutWorkspace } from "@lervo/agent-workforce";
import {
  conversationWorkstream,
  readWorkstreamConversationBindings,
  withConversationBinding,
  withConversationSelected,
  withoutConversationBindings,
  withWorkstreamBindingsLock,
  writeWorkstreamConversationBindings,
  type WorkstreamConversationBindings,
} from "@lervo/repository-knowledge";

import { checkoutPathDigests } from "./checkout-path-digests.js";

/**
 * The conversation whose worktree `checkoutRoot` is, found by the same workspace-record lookup each
 * prompt already makes; null for the registered checkout itself, a worker's or an unrecorded
 * checkout, and whenever the records cannot be read, so selection falls back to the branch.
 */
export async function checkoutConversationId(
  repositoryRoot: string,
  checkoutRoot: string,
): Promise<string | null> {
  if (resolve(checkoutRoot) === resolve(repositoryRoot)) return null;
  try {
    const newest = await readNewestCheckoutWorkspace(
      repositoryRoot,
      await checkoutPathDigests(checkoutRoot),
    );
    return newest !== null && isConversationWorkspace(newest)
      ? (newest.conversationId ?? null)
      : null;
  } catch {
    return null;
  }
}

/**
 * A conversation worktree's own binding, read so that any failure leaves selection to the branch:
 * the file is a local convenience, and an unreadable one is neither guessed at nor overwritten. A
 * failed write is dropped for the same reason; the conversation re-binds from its branch later.
 */
export class ConversationScope {
  private constructor(
    private readonly bindingsRoot: string,
    readonly conversationId: string,
    private readonly bindings: WorkstreamConversationBindings | null,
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

  /**
   * The bindings after binding the conversation to the workstream, or after selecting it again;
   * null when the file needs no write.
   */
  planBind(workstreamId: string): WorkstreamConversationBindings | null {
    return this.workstreamId === workstreamId
      ? withConversationSelected(this.bindings, this.conversationId)
      : withConversationBinding(this.bindings, {
          conversationId: this.conversationId,
          workstreamId,
        });
  }

  /** Writes planned bindings; call it while holding the bindings lock. */
  async write(next: WorkstreamConversationBindings): Promise<void> {
    try {
      await writeWorkstreamConversationBindings(this.bindingsRoot, next);
    } catch {
      // The branch binding still selects.
    }
  }
}

/**
 * Whether any conversation is bound to the workstream. An unreadable file answers yes, so a caller
 * never takes a workstream for unbound because it could not read its binding.
 */
export async function conversationBindsWorkstream(
  bindingsRoot: string,
  workstreamId: string,
): Promise<boolean> {
  try {
    const bindings = await readWorkstreamConversationBindings(bindingsRoot);
    return (bindings?.bindings ?? []).some((binding) => binding.workstreamId === workstreamId);
  } catch {
    return true;
  }
}

/**
 * Binds a conversation to the workstream its worktree started with, once its workspace record
 * exists. Best effort: without it, the conversation binds from its branch on its first selection.
 */
export async function bindConversationWorkstream(
  bindingsRoot: string,
  conversationId: string,
  workstreamId: string,
): Promise<void> {
  try {
    await withWorkstreamBindingsLock(bindingsRoot, async () => {
      const scope = await ConversationScope.open(bindingsRoot, conversationId);
      const next = scope?.planBind(workstreamId) ?? null;
      if (scope !== null && next !== null) await scope.write(next);
    });
  } catch {
    // A lock that stays busy leaves the binding to the first selection.
  }
}

/**
 * Removes the bindings of retired conversations. A retired conversation never resumes, since
 * restoring it opens a new workspace with its own workstream, so its binding would only hold a
 * place a live conversation needs. Best effort: a binding left behind is dropped past the bound.
 */
export async function unbindRetiredConversations(
  bindingsRoot: string,
  conversationIds: readonly string[],
): Promise<void> {
  if (conversationIds.length === 0) return;
  try {
    await withWorkstreamBindingsLock(bindingsRoot, async () => {
      const next = withoutConversationBindings(
        await readWorkstreamConversationBindings(bindingsRoot),
        conversationIds,
      );
      if (next !== null) await writeWorkstreamConversationBindings(bindingsRoot, next);
    });
  } catch {
    // Retirement already succeeded; the bound evicts what stays.
  }
}
