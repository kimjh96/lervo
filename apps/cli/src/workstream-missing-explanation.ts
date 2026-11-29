import { observeCheckedOutBranch } from "./workstream-branch-selection.js";
import { checkoutConversationId } from "./workstream-conversation-scope.js";

const START = "Start one with `lervo workstream start`";

/**
 * Why the checkout selects no workstream and what to run next. It names the branch, which the
 * caller already sees in Git, and never a path.
 */
export function missingWorkstreamMessage(scope: {
  branch: string | null;
  conversation: boolean;
}): string {
  if (scope.conversation)
    return `This conversation has no workstream yet, on branch \`${scope.branch ?? "(detached)"}\` or any other. ${START}; it then continues on every branch this conversation's worktree checks out.`;
  if (scope.branch !== null)
    return `Branch \`${scope.branch}\` has no workstream yet: outside a conversation worktree, each branch keeps its own. ${START}, or switch to the branch whose workstream this work continues.`;
  return `No current workstream exists. ${START}.`;
}

/**
 * The plan with its absent-workstream blocker explained for this checkout. A projection that exists
 * but is invalid keeps its own message.
 */
export async function explainMissingWorkstream<
  Plan extends {
    currentSnapshotContentHash: string | null;
    blockers: Array<{ code: string; message: string }>;
  },
>(plan: Plan, roots: { checkoutRoot: string; repositoryRoot: string }): Promise<Plan> {
  if (
    plan.currentSnapshotContentHash !== null ||
    !plan.blockers.some((blocker) => blocker.code === "missing_current_workstream")
  )
    return plan;
  const message = missingWorkstreamMessage({
    branch: await observeCheckedOutBranch(roots.checkoutRoot),
    conversation: (await checkoutConversationId(roots.repositoryRoot, roots.checkoutRoot)) !== null,
  });
  return {
    ...plan,
    blockers: plan.blockers.map((blocker) =>
      blocker.code === "missing_current_workstream" ? { ...blocker, message } : blocker,
    ),
  };
}
