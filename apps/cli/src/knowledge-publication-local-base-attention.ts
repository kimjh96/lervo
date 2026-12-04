// ADR-0704: attention for a checkout's base branch that cannot follow its remote copy, and for the
// last move that rewrote it, with its undo.
import type { KnowledgePublicationAttentionItemV1 } from "@lervo/application-contract";
import type {
  KnowledgePublicationAcknowledged,
  readKnowledgePublicationState,
} from "@lervo/repository-knowledge-runtime";

type KnowledgePublicationState = NonNullable<
  Awaited<ReturnType<typeof readKnowledgePublicationState>>
>;

/**
 * ADR-0704: a base branch that cannot follow its remote copy, which holds Lervo's effects or lags,
 * and the last move that rewrote it, with its undo, until the owner acknowledges it.
 */
export function localBaseAttentionItems(
  publication: KnowledgePublicationState,
  acknowledged: KnowledgePublicationAcknowledged | null,
  item: (
    failureCode: string,
    detail: string,
    firstObservedAt: string,
    instruction: string,
  ) => KnowledgePublicationAttentionItemV1,
): KnowledgePublicationAttentionItemV1[] {
  const items: KnowledgePublicationAttentionItemV1[] = [];
  const held = publication.localBase;
  if (held !== undefined)
    items.push(
      item(
        "knowledge_publication_local_base_held",
        `${held.reason} at head ${held.head.slice(0, 12)}`,
        held.since,
        LOCAL_BASE_INSTRUCTIONS[held.reason],
      ),
    );
  const move = publication.localBaseMove;
  if (move !== undefined && move.to !== acknowledged?.localBaseMove)
    items.push(
      item(
        "knowledge_publication_local_base_moved",
        `${move.from.slice(0, 12)} to ${move.to.slice(0, 12)}, ${move.replayed} Lervo commit(s) replayed`,
        move.at,
        `Lervo moved this checkout's base branch to its remote copy and replayed its own unpublished commits on top, so their commit ids changed. It moves the branch only when it holds no commit of yours and touches no uncommitted edit. To undo, run git reset --keep ${move.from}. Run lervo knowledge convergence owner acknowledge to end this notice.`,
      ),
    );
  return items;
}

/** ADR-0704: what to do about each reason the local base branch stays where it is. */
const LOCAL_BASE_INSTRUCTIONS = {
  other_commits:
    "The checkout's base branch holds commits that are neither Lervo's nor on its remote copy, such as your own unpushed work or a merge. Lervo commits none of its changes on top of them and does not move the branch. Push them through a pull request, or move them to another branch; once the remote holds them, Lervo brings the branch up to date and its changes resume.",
  replay_conflict:
    "One of Lervo's unpublished commits no longer applies on the remote base. The publication supersedes it, and the next cycle brings the branch up to date without it; convergence regenerates what it carried.",
  publication_open:
    "The remote base moved while a knowledge publication pull request is open. The checkout's base branch keeps the commits that pull request carries until it merges or closes, then follows the remote base. Nothing is needed unless the pull request stays open; its own wait notice says why.",
  local_changes:
    "An uncommitted edit or untracked file in the checkout sits at a path that moving the base branch would change, so Lervo left the branch where it is. Commit, move, or discard it, and the next cycle moves the branch.",
} as const;
