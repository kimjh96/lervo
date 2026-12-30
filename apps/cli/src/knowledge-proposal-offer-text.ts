// The words that offer stored document proposals to an agent session, within one named length
// (delivery.md "The offer"). A line is whole or left out, so no answer shows half of an offer.
import type { InspectedDocumentProposal } from "@lervo/repository-knowledge-runtime";

import type { ThreeWayMerge } from "./knowledge-proposal-git.js";
import { PROPOSAL_HOLD_HOURS } from "./knowledge-proposal-handing.js";

/** The longest text one offer makes, whatever waits: about seven proposals. */
export const PROPOSAL_OFFER_CHARACTERS = 2_400;

export interface Offer {
  proposal: InspectedDocumentProposal;
  merge: ThreeWayMerge;
  /** Whether this change touches the document; an untouched one is handed over because it aged. */
  touched: boolean;
}

/** What the checkout holds that a proposal is merged with. */
const OFFERED_OVER = { staged: "what you staged", uncommitted: "the uncommitted file" } as const;

function offerLine({ proposal, merge }: Offer): string {
  const over = proposal.uncommitted ? OFFERED_OVER.uncommitted : OFFERED_OVER.staged;
  const how =
    merge.status === "clean"
      ? `applies cleanly over ${over}: \`lervo knowledge proposal apply ${proposal.proposalId}\` writes it into the working tree`
      : `conflicts with ${over}: apply it by hand, or decline it`;
  return `- ${proposal.path} (${proposal.kinds.join(", ")}, stored ${proposal.storedAt}) ${how}.`;
}

const DECLINE =
  "decline it with `lervo knowledge proposal decline <id> --reason out_of_scope|incorrect|superseded`";
const TOUCHED_HEADING = `Lervo holds reviewed proposals for documents this change touches (ADR-0687). Apply each as a separate commit in this pull request, or ${DECLINE}:`;
const HANDED_HEADING = `Lervo holds reviewed proposals unapplied for 7 days or more for documents no pull request touched, and hands these to you alone (ADR-1154). Apply each as a separate commit in a pull request, or ${DECLINE}. What you leave goes to another agent after ${PROPOSAL_HOLD_HOURS} hours:`;

/** The offer's text; empty for no offers. */
export function offerText(offers: readonly Offer[]): string {
  const section = (heading: string, lines: readonly Offer[]) =>
    lines.length === 0 ? [] : [heading, ...lines.map(offerLine)];
  return [
    ...section(
      TOUCHED_HEADING,
      offers.filter((offer) => offer.touched),
    ),
    ...section(
      HANDED_HEADING,
      offers.filter((offer) => !offer.touched),
    ),
  ].join("\n");
}
