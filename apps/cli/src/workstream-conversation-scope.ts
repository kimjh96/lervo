import { resolve } from "node:path";

import { isConversationWorkspace, readNewestCheckoutWorkspace } from "@lervo/agent-workforce";
import {
  conversationWorkstream,
  readWorkstreamConversationBindings,
  withConversationBinding,
  withConversationSelected,
  withoutConversationBindings,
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

  /** Binds the conversation to the workstream, or records that it was selected again. */
  async bind(workstreamId: string): Promise<void> {
    const next =
      this.workstreamId === workstreamId
        ? withConversationSelected(this.bindings, this.conversationId)
        : withConversationBinding(this.bindings, {
            conversationId: this.conversationId,
            workstreamId,
          });
    if (next === null) return;
    try {
      await writeWorkstreamConversationBindings(this.bindingsRoot, next);
      this.bindings = next;
    } catch {
      // The branch binding still selects.
    }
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
    const next = withoutConversationBindings(
      await readWorkstreamConversationBindings(bindingsRoot),
      conversationIds,
    );
    if (next !== null) await writeWorkstreamConversationBindings(bindingsRoot, next);
  } catch {
    // Retirement already succeeded; the bound evicts what stays.
  }
}
