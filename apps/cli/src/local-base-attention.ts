// ADR-0704: attention for a checkout's base branch that cannot follow its remote copy, and for the
// last move that rewrote it, with its undo. ADR-0708 moved the record out of publication state.
import type { KnowledgePublicationAttentionItemV1 } from "@lervo/application-contract";
import type { LocalBaseRecord } from "@lervo/repository-knowledge-runtime";

/** One local base item; the kind stays `knowledge_publication` for readers of earlier reports. */
function item(
  failureCode: string,
  detail: string,
  firstObservedAt: string,
  instruction: string,
): KnowledgePublicationAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "knowledge_publication",
    itemId: `knowledge_publication_${failureCode}`,
    state: "lervo_debt",
    failureCode,
    detail,
    pullRequestUrl: null,
    occurrences: 1,
    firstObservedAt,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction,
  };
}

/**
 * ADR-0704: a base branch that cannot follow its remote copy, which holds Lervo's effects or lags,
 * and the last move that rewrote it, with its undo, until the owner acknowledges it.
 */
export function localBaseAttentionItems(
  record: LocalBaseRecord,
): KnowledgePublicationAttentionItemV1[] {
  const items: KnowledgePublicationAttentionItemV1[] = [];
  const held = record.localBase;
  if (held !== undefined)
    items.push(
      item(
        "knowledge_publication_local_base_held",
        `${held.reason} at head ${held.head.slice(0, 12)}`,
        held.since,
        LOCAL_BASE_INSTRUCTIONS[held.reason],
      ),
    );
  const move = record.localBaseMove;
  if (move !== undefined && move.to !== record.acknowledgedMove)
    items.push(
      item(
        "knowledge_publication_local_base_moved",
        `${move.from.slice(0, 12)} to ${move.to.slice(0, 12)}, ${move.replayed} Lervo commit(s) replayed`,
        move.at,
        `Lervo moved this checkout's base branch to its remote copy and replayed its own commits on top, so their commit ids changed. It moves the branch only when it holds no commit of yours and touches no uncommitted edit. To undo, run git reset --keep ${move.from}. Run lervo knowledge convergence owner acknowledge to end this notice.`,
      ),
    );
  return items;
}

/** ADR-0704: what to do about each reason the local base branch stays where it is. */
const LOCAL_BASE_INSTRUCTIONS = {
  other_commits:
    "The checkout's base branch holds commits that are neither Lervo's nor on its remote copy, such as your own unpushed work or a merge. Lervo commits none of its changes on top of them and does not move the branch. Push them through a pull request, or move them to another branch; once the remote holds them, Lervo brings the branch up to date and its changes resume.",
  replay_conflict:
    "One of Lervo's own commits on the base branch no longer applies on its remote copy, so Lervo left the branch where it is. git reset --keep to the remote copy drops Lervo's commits; git reflog keeps them.",
  local_changes:
    "An uncommitted edit or untracked file in the checkout sits at a path that moving the base branch would change, and it differs from what the move would write there, so Lervo left the branch where it is. Commit, move, or discard it, and the next cycle moves the branch.",
  fetch_failed:
    "Fetching the base branch from origin failed, so its remote copy may be stale and Lervo left the branch where it is. Lervo fetches again after the next cycle; check the remote and this host's network or Git credentials if this stays.",
} as const;
