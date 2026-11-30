// The turn's end message for changes that conflict (Lervo ADE coordination, "Reconciliation"):
// `Stop` blocks once and names each path and its holder, so the agent can mention the holder or
// say what waits on it before the turn ends.
import { MAX_CLAIM_REASON_CHARACTERS } from "@lervo/adapter-contract";

import type { ClaimHolder } from "./claim-contract.js";
import { changedSentence, CONFLICT_REASON, holderLabel, listedPaths } from "./claim-message.js";
import type { ReconciliationConflict } from "./conversation-reconciliation.js";

/** The most holders the message names; the rest are counted. */
const NAMED_CONFLICTS = 6;

function inConversation(holder: ClaimHolder): string {
  return holder.conversationTitle === null ? "" : ` in "${holder.conversationTitle}"`;
}

/** A lease names no time: it renews while its holder works, so its expiry is not when it frees. */
function heldSentence(conflict: ReconciliationConflict, holder: ClaimHolder): string {
  const subject = listedPaths(conflict.paths);
  const plural = conflict.paths.length > 1;
  if (holder.origin === "lervo")
    return `${subject} ${plural ? "are" : "is"} claimed by Lervo's knowledge maintenance.`;
  if (conflict.code === "path_changed_unsealed")
    return changedSentence(
      subject,
      plural,
      holder,
      `${holderLabel(holder)}${inConversation(holder)}`,
    );
  if (conflict.code === "path_awaiting_integration")
    return `${subject} ${plural ? "are" : "is"} part of a sealed change by ${holderLabel(holder)}${inConversation(holder)} that has not integrated yet.`;
  return `${subject} ${plural ? "are" : "is"} claimed by ${holderLabel(holder)}${inConversation(holder)}.`;
}

function sentence(conflict: ReconciliationConflict): string {
  if (conflict.holder !== null) return heldSentence(conflict, conflict.holder);
  const subject = listedPaths(conflict.paths);
  const be = conflict.paths.length > 1 ? "are" : "is";
  if (conflict.code === "outside_responsibility")
    return `${subject} ${be} outside your responsibility paths.`;
  if (conflict.code === "lease_path_limit")
    return `${subject} cannot join this conversation's claims, which are at their limit; seal the committed part of the change first with \`lervo workspace seal --write\`.`;
  return `${subject} ${be} held by another agent.`;
}

/** Who the agent may mention: team holders only, since Lervo's own agents are never mentioned. */
function guidance(conflicts: readonly ReconciliationConflict[]): string {
  const mentioned = [
    ...new Set(
      conflicts.flatMap((conflict) =>
        conflict.holder?.origin === "team" ? [`@${conflict.holder.displayName}`] : [],
      ),
    ),
  ];
  return mentioned.length === 0
    ? "End your turn saying what waits on these paths."
    : `Mention ${mentioned.join(" and ")} with the change you need, or end your turn saying what waits on ${mentioned.length === 1 ? "it" : "them"}.`;
}

/** The `Stop` block's reason for a reconciliation's conflicts, at most 2,048 characters. */
export function reconciliationMessage(conflicts: readonly ReconciliationConflict[]): string {
  const named = conflicts.slice(0, NAMED_CONFLICTS).map(sentence);
  const more = conflicts.length - named.length;
  const message = [
    "Lervo found changes in this turn that conflict with other work.",
    ...named,
    ...(more > 0 ? [`${more} more ${more === 1 ? "holder" : "holders"} also conflict.`] : []),
    `${CONFLICT_REASON} Do not write these paths another way.`,
    guidance(conflicts),
    "Lervo checks again when this turn ends: what still conflicts then stays unresolved, and sealing waits until it resolves.",
  ].join(" ");
  return message.length <= MAX_CLAIM_REASON_CHARACTERS
    ? message
    : `${message.slice(0, MAX_CLAIM_REASON_CHARACTERS - 1)}…`;
}

/**
 * The `Stop` block's reason when Lervo could not finish checking the turn's changes, with the
 * failure's `code`. The turn's next `Stop` checks again, and when the turn still ends unchecked,
 * the resident checks once more and resumes the agent, so the agent never waits on it (#819).
 */
export function unverifiedReconciliationMessage(code: string): string {
  return (
    `Lervo could not finish checking this turn's changes against other conversations' work ` +
    `(${code}), so they are unchecked. Do not stop to wait for it: Lervo checks again when this ` +
    `turn ends, and after it, and tells you here what it finds. Commit the work that is finished ` +
    `now, since a commit needs no check. If work stays uncommitted, end your turn saying that it ` +
    `waits on Lervo's check, and name its files.`
  );
}
