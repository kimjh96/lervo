// Who works on which stored document proposal (ADR-1154). A proposal no pull request touches is
// handed to one agent at a time, a few at once, and handed on when that agent leaves it. Agents have
// their batches beside each other, so one that leaves its own keeps nobody else waiting. The hold
// lives in the gate's private state, so two sessions asking at once never get the same one.
import { inOneOrder } from "@lervo/name-order-contract";
import type { InspectedDocumentProposal } from "@lervo/repository-knowledge-runtime";

import {
  updateProposalGateState,
  type ProposalApplication,
  type ProposalGateState,
  type ProposalHanding,
} from "./knowledge-proposal-state.js";

/** The most proposals for untouched documents one agent is handed at once. */
export const MAXIMUM_HANDED_PROPOSALS = 5;
/** How long an agent has for what it was handed, and the least time between two of its batches. */
export const PROPOSAL_HOLD_HOURS = 24;
const PROPOSAL_HOLD_MS = PROPOSAL_HOLD_HOURS * 60 * 60_000;
/** How long a hold stands before its text was shown; longer than a provider waits for a hook. */
const PROPOSAL_SHOWING_MS = 2 * 60_000;
/** How long a written merge keeps its proposal with the pull request that carries it. */
const PROPOSAL_LANDING_MS = 7 * 24 * 60 * 60_000;

/** The agent session a proposal is handed to. */
export interface ProposalHolder {
  readonly agentId: string;
  readonly sessionDigest: string;
}

type Proposal = Pick<
  InspectedDocumentProposal,
  "itemId" | "itemContentHash" | "storedAt" | "kinds"
>;

const isSame = (
  left: { itemId: string; itemContentHash: string },
  right: { itemId: string; itemContentHash: string },
) => left.itemId === right.itemId && left.itemContentHash === right.itemContentHash;

/** Whether `apply` wrote this proposal not long ago, so a pull request is bringing it. */
function isLanding(
  applications: readonly ProposalApplication[],
  proposal: Pick<Proposal, "itemId" | "itemContentHash">,
  now: Date,
): boolean {
  return applications.some(
    (item) => isSame(item, proposal) && now.getTime() - Date.parse(item.at) < PROPOSAL_LANDING_MS,
  );
}

const isHeld = (handing: ProposalHanding, now: Date) => Date.parse(handing.until) > now.getTime();

/** Whether it corrects what a document says, which goes before a change of its wording or place. */
const corrects = (proposal: Proposal) => proposal.kinds.includes("freshness");

/**
 * The aged proposals `agentId` may be handed now: those no agent has, the ones handed longest ago
 * last, so one that every agent leaves never keeps the others waiting. Empty for an agent that was
 * handed a batch within the hold, whatever became of it: applying one must not bring the next.
 */
export function proposalsToHand<P extends Proposal>(
  state: Pick<ProposalGateState, "applications" | "handings">,
  aged: readonly P[],
  agentId: string,
  now: Date,
): P[] {
  const held = state.handings.filter((handing) => isHeld(handing, now));
  if (held.some((handing) => handing.batch && handing.agentId === agentId)) return [];
  const lastShown = (proposal: P) =>
    state.handings.find((handing) => isSame(handing, proposal))?.shownAt ?? "";
  return aged
    .filter(
      (proposal) =>
        !isLanding(state.applications, proposal, now) &&
        !held.some((handing) => isSame(handing, proposal)),
    )
    .toSorted(
      (left, right) =>
        inOneOrder(lastShown(left), lastShown(right)) ||
        Number(corrects(right)) - Number(corrects(left)) ||
        inOneOrder(left.storedAt, right.storedAt),
    );
}

/** The state with `handed` in place of what it said of those proposals, without what is over. */
function withHandings(
  state: ProposalGateState,
  handed: readonly ProposalHanding[],
  pending: readonly Proposal[],
  now: Date,
): ProposalGateState {
  const kept = state.handings.filter(
    (handing) =>
      !handed.some((item) => item.itemId === handing.itemId) &&
      // A settled proposal's hold still says that its agent had a batch.
      (pending.some((proposal) => isSame(proposal, handing)) || isHeld(handing, now)),
  );
  return { ...state, handings: [...kept, ...handed] };
}

/**
 * Holds `chosen` for `holder` until their text is shown, all of them or, when another session was
 * handed something since they were chosen, none. Returns whether it holds them.
 */
export async function holdProposals(
  evidenceRoot: string,
  input: {
    chosen: readonly Proposal[];
    aged: readonly Proposal[];
    holder: ProposalHolder;
    now: Date;
  },
): Promise<boolean> {
  const { chosen, aged, holder, now } = input;
  let held = false;
  await updateProposalGateState(evidenceRoot, (state) => {
    const free = proposalsToHand(state, aged, holder.agentId, now);
    held = chosen.every((proposal) => free.some((item) => isSame(item, proposal)));
    if (!held) return state;
    const until = new Date(now.getTime() + PROPOSAL_SHOWING_MS).toISOString();
    return withHandings(
      state,
      chosen.map((proposal) => ({
        itemId: proposal.itemId,
        itemContentHash: proposal.itemContentHash,
        ...holder,
        batch: true,
        // Kept from an earlier agent's turn, so a text nobody saw does not lose its place.
        shownAt: state.handings.find((item) => isSame(item, proposal))?.shownAt ?? null,
        until,
      })),
      aged,
      now,
    );
  });
  return held;
}

/** Gives `holder` its time for the proposals whose text it was really shown. */
export async function keepShownProposals(
  evidenceRoot: string,
  input: {
    shown: readonly (Proposal & { batch: boolean })[];
    pending: readonly Proposal[];
    holder: ProposalHolder;
    now: Date;
  },
): Promise<void> {
  const { shown, pending, holder, now } = input;
  const until = new Date(now.getTime() + PROPOSAL_HOLD_MS).toISOString();
  await updateProposalGateState(evidenceRoot, (state) => {
    // A session whose change touches a document that was handed over leaves that hold as it is,
    // its own agent's too: the batch it belongs to is still that agent's for the day.
    const held = (proposal: Proposal) =>
      state.handings.some((item) => isSame(item, proposal) && isHeld(item, now));
    return withHandings(
      state,
      shown
        .filter((proposal) => proposal.batch || !held(proposal))
        .map((proposal) => ({
          itemId: proposal.itemId,
          itemContentHash: proposal.itemContentHash,
          ...holder,
          batch: proposal.batch,
          shownAt: now.toISOString(),
          until,
        })),
      pending,
      now,
    );
  });
}
