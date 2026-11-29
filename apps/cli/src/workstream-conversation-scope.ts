import { resolve } from "node:path";

import { isConversationWorkspace, readNewestCheckoutWorkspace } from "@lervo/agent-workforce";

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
