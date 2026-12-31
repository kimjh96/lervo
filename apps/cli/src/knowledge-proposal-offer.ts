// Offering stored document proposals (ADR-0687, delivery.md "Proposals for repository
// documents"). At the commit gate and at a prompt, an agent session whose branch or index touches a
// document with a proposal pending on the base branch is offered it once, merged three ways with
// what it holds, and a commit that brought a proposal to the base branch settles it as `applied`.
// A proposal pending 7 days or more is handed to one agent at a time, touched or not, so a document
// no pull request touches does not keep its proposal forever (pli_3d433ef4, ADR-1154).
// A check that cannot finish says so and is kept as Lervo debt; it never passes (rule_71ba2fb3).
import { messageText } from "@lervo/message-catalog";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  agedDocumentProposals,
  committedDocuments,
  DocumentProposalBaseUnresolved,
  inspectDocumentProposals,
  knowledgeStoreWritable,
  readDocumentProposalContent,
  readKnowledgeStore,
  recordDocumentProposalOffered,
  settleAppliedDocumentProposal,
  documentProposalOffered,
  type InspectedDocumentProposal,
  type TimedDocumentProposal,
} from "@lervo/repository-knowledge-runtime";

import { providerSessionDigest } from "./hosted-session-events.js";
import {
  holdProposals,
  keepShownProposals,
  MAXIMUM_HANDED_PROPOSALS,
  proposalsToHand,
  type ProposalHolder,
} from "./knowledge-proposal-handing.js";
import {
  offerText,
  PROPOSAL_OFFER_CHARACTERS,
  type Offer,
} from "./knowledge-proposal-offer-text.js";
import {
  branchChangedPaths,
  lastCommitOf,
  mergeThreeWays,
  stagedBytes,
  stagedPaths,
  workingBytes,
  type ThreeWayMerge,
} from "./knowledge-proposal-git.js";
import {
  readProposalGateState,
  updateProposalGateState,
  withUncheckedGate,
} from "./knowledge-proposal-state.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import { failureIdentity } from "./work-save-failures.js";

export type ProposalOfferAnswer =
  | { status: "none" }
  | {
      status: "offered";
      text: string;
      proposalIds: string[];
      /** Records the offer; called once its text was really shown, so none is lost in between. */
      shown(): Promise<void>;
    }
  | { status: "unchecked"; text: string; reason: string };

/** What the gate reads and writes, so a test can stand in for the launch records and the store. */
export interface ProposalOfferPorts {
  sessionAgent(
    provider: TerminalIntegrationProvider,
    providerSessionId: string,
  ): Promise<SessionAgentLookup>;
  openStore(evidenceRoot: string): Promise<KnowledgeStoreStorage>;
}

export function defaultProposalOfferPorts(
  environment: NodeJS.ProcessEnv = process.env,
): ProposalOfferPorts {
  return {
    sessionAgent: (provider, sessionId) => lookUpSessionAgent(provider, sessionId, environment),
    openStore: (root) => openKnowledgeStoreStorage(root),
  };
}

const NONE = { status: "none" } as const;
/** An unchecked look that could not be kept, when the failure has no code of its own. */
const PROPOSAL_CHECK_UNRECORDED = "proposal_check_unrecorded";
/** What was handed to an agent was shown, and its time for it could not be kept. */
const PROPOSAL_HOLD_UNKEPT = "proposal_hold_unkept";

class UncheckedProposalCheck extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * Keeps a check that did not finish as Lervo debt, and returns what the answer says of it: nothing
 * was offered, and nothing passed as checked. Without the repository, or when its record cannot be
 * written, nothing is kept, and the text says so.
 */
export async function keptUncheckedProposals(
  evidenceRoot: string | null,
  reason: string,
  now: Date,
): Promise<string> {
  if (evidenceRoot === null)
    return messageText("proposal.uncheckedUnkept", { reason, cause: reason });
  return updateProposalGateState(evidenceRoot, (state) =>
    withUncheckedGate(state, reason, now),
  ).then(
    () => messageText("proposal.unchecked", { reason }),
    (error: unknown) =>
      messageText("proposal.uncheckedUnkept", {
        reason,
        cause: failureIdentity(error).code ?? PROPOSAL_CHECK_UNRECORDED,
      }),
  );
}

/**
 * Settles proposals a commit on the base branch applied: by hand, once the base branch's bytes
 * equal the proposal, or through `apply`, once they equal the merge it wrote. A commit only on a
 * pull request's branch settles nothing, so a pull request abandoned before it lands leaves the
 * proposal in the store. Returns those settled.
 */
async function settleApplied(input: {
  storage: KnowledgeStoreStorage;
  evidenceRoot: string;
  executionRoot: string;
  baseRef: string;
  proposals: readonly InspectedDocumentProposal[];
  sessionDigest: string;
  now: Date;
}): Promise<string[]> {
  const state = await readProposalGateState(input.evidenceRoot);
  const settled: string[] = [];
  for (const proposal of input.proposals) {
    const application = state.applications.find(
      (item) =>
        item.itemId === proposal.itemId && item.itemContentHash === proposal.itemContentHash,
    );
    const applied =
      proposal.currentHash === proposal.contentHash ||
      (application !== undefined && proposal.currentHash === application.appliedHash);
    if (!applied) continue;
    const commitSha = await lastCommitOf(input.executionRoot, proposal.path, input.baseRef);
    if (commitSha === null) continue;
    const settlement = await settleAppliedDocumentProposal(input.storage, {
      proposal,
      sessionDigest: input.sessionDigest,
      commitSha,
      now: input.now,
    });
    // Newer content for the same base is a proposal this commit did not apply.
    if (settlement !== "replaced") settled.push(proposal.itemId);
  }
  if (settled.length > 0)
    await updateProposalGateState(input.evidenceRoot, (current) => ({
      ...current,
      applications: current.applications.filter((item) => !settled.includes(item.itemId)),
    }));
  return settled;
}

async function merged(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  proposal: InspectedDocumentProposal,
): Promise<ThreeWayMerge> {
  const base =
    proposal.baseHash === null
      ? null
      : Buffer.from(
          (await readDocumentProposalContent(storage, { contentHash: proposal.baseHash })) ?? [],
        );
  const theirs = await readDocumentProposalContent(storage, proposal);
  return mergeThreeWays(
    base,
    await (proposal.uncommitted ? workingBytes : stagedBytes)(executionRoot, proposal.path),
    theirs === null ? null : Buffer.from(theirs),
  );
}

/**
 * Adds an offer for each of `proposals` to `offers`, in order, until one does not fit in `room`
 * characters. That one and those after it are not offered, so a later prompt or commit brings them.
 */
async function addOffers(
  offers: readonly Offer[],
  proposals: readonly InspectedDocumentProposal[],
  input: { storage: KnowledgeStoreStorage; executionRoot: string; touched: boolean; room: number },
): Promise<{ offers: readonly Offer[]; full: boolean }> {
  let added = offers;
  for (const proposal of proposals) {
    const merge = await merged(input.storage, input.executionRoot, proposal);
    const next = [...added, { proposal, merge, touched: input.touched }];
    if (offerText(next).length > input.room) return { offers: added, full: true };
    added = next;
  }
  return { offers: added, full: false };
}

/** What is offered, and who is given time for it once it was shown. */
interface MadeOffer {
  text: string;
  proposals: (TimedDocumentProposal & { batch: boolean })[];
  pending: readonly InspectedDocumentProposal[];
}

async function offerWithStore(input: {
  storage: KnowledgeStoreStorage;
  evidenceRoot: string;
  executionRoot: string;
  holder: ProposalHolder;
  /** The characters the answer has left; the offer takes no more, nor more than its own limit. */
  room: number;
  now: Date;
}): Promise<typeof NONE | MadeOffer> {
  const { storage, holder, now } = input;
  const { sessionDigest } = holder;
  if (knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) !== "store")
    return NONE;
  // Recording what the gate did needs the store's writer; without it nothing may pass as checked.
  if (!knowledgeStoreWritable(storage))
    throw new UncheckedProposalCheck("knowledge_writer_upgrade_pending");
  const { baseRef, proposals } = await inspectDocumentProposals(storage, input.executionRoot);
  const settled = await settleApplied({ ...input, sessionDigest, baseRef, proposals });
  // What the pull request touches: the branch's changes since its base, in whatever commit form
  // they were made, and what is staged now.
  const touched = new Set([
    ...(await branchChangedPaths(input.executionRoot, baseRef)),
    ...(await stagedPaths(input.executionRoot)),
  ]);
  const pending = proposals.filter(
    (proposal) => proposal.pending && !settled.includes(proposal.itemId),
  );
  // A proposal pending 7 days or more is handed to one agent, whatever its change touches.
  const aged = agedDocumentProposals(pending, now);
  const state = await readProposalGateState(input.evidenceRoot);
  const handable = proposalsToHand(state, aged, holder.agentId, now).filter(
    (proposal) => !touched.has(proposal.path),
  );
  const own = pending.filter((proposal) => touched.has(proposal.path));
  // A proposal the branch already holds, as itself or as the merge `apply` wrote, is applied there
  // and only waits for its pull request to land, so it is not offered again. No branch holds an
  // uncommitted setup file.
  const onBranch = await committedDocuments(
    input.executionRoot,
    [...own, ...handable].map((proposal) => proposal.path),
  );
  const applied = (proposal: InspectedDocumentProposal) => {
    const bytes = onBranch.get(proposal.path);
    const branchHash = bytes === undefined ? null : sha256(bytes);
    return (
      !proposal.uncommitted &&
      (branchHash === proposal.contentHash ||
        state.applications.some(
          (item) =>
            item.itemId === proposal.itemId &&
            item.itemContentHash === proposal.itemContentHash &&
            item.appliedHash === branchHash,
        ))
    );
  };
  const making = {
    storage,
    executionRoot: input.executionRoot,
    room: Math.min(input.room, PROPOSAL_OFFER_CHARACTERS),
  };
  const mine = await addOffers(
    [],
    own.filter(
      (proposal) =>
        !applied(proposal) && !documentProposalOffered(storage, proposal, sessionDigest),
    ),
    { ...making, touched: true },
  );
  let { offers } = mine;
  if (!mine.full) {
    const batch = handable
      .filter((proposal) => !applied(proposal))
      .slice(0, MAXIMUM_HANDED_PROPOSALS);
    const both = (await addOffers(offers, batch, { ...making, touched: false })).offers;
    const chosen = both.filter((offer) => !offer.touched).map(({ proposal }) => proposal);
    if (
      chosen.length > 0 &&
      (await holdProposals(input.evidenceRoot, { chosen, aged, holder, now }))
    )
      offers = both;
  }
  if (offers.length === 0) return NONE;
  return {
    text: offerText(offers),
    proposals: offers.map((offer) => ({ ...offer.proposal, batch: !offer.touched })),
    pending,
  };
}

/**
 * Records what was shown. One that cannot be recorded is shown again, which loses nothing; a hold
 * that cannot be kept lets another agent be handed the same proposals, so it stays as Lervo debt.
 */
async function recordShown(
  ports: ProposalOfferPorts,
  evidenceRoot: string,
  { proposals, pending }: MadeOffer,
  holder: ProposalHolder,
  now: Date,
): Promise<void> {
  const { sessionDigest } = holder;
  try {
    await keepShownProposals(evidenceRoot, { shown: proposals, pending, holder, now });
  } catch {
    await keptUncheckedProposals(evidenceRoot, PROPOSAL_HOLD_UNKEPT, now);
  }
  const storage = await ports.openStore(evidenceRoot).catch(() => null);
  if (storage === null) return;
  try {
    for (const proposal of proposals)
      if (!documentProposalOffered(storage, proposal, sessionDigest))
        recordDocumentProposalOffered(storage, proposal, sessionDigest, now);
  } catch {
    // Shown again instead.
  } finally {
    await storage.close();
  }
}

/**
 * The proposal gate of one agent session. A session no launch record names an agent of is not
 * offered anything; one whose records do not read, a store that does not open or read, a writer
 * that cannot record, and a Git read that fails are each `unchecked`, kept as Lervo debt.
 */
export async function offerDocumentProposals(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
  /** The characters the answer has left for the offer; without it, the offer's own limit holds. */
  room?: number;
  ports?: ProposalOfferPorts;
}): Promise<ProposalOfferAnswer> {
  const ports = input.ports ?? defaultProposalOfferPorts();
  let answer: ProposalOfferAnswer;
  try {
    const agent = await ports.sessionAgent(input.provider, input.providerSessionId);
    if (agent.status === "unreadable")
      throw new UncheckedProposalCheck("launch_records_unreadable");
    if (agent.status === "none") return NONE;
    const storage = await ports.openStore(input.evidenceRoot).catch(() => {
      throw new UncheckedProposalCheck("knowledge_store_unreadable");
    });
    try {
      const holder = {
        agentId: agent.agent.agentId,
        sessionDigest: providerSessionDigest(input.provider, input.providerSessionId),
      };
      const offer = await offerWithStore({
        storage,
        evidenceRoot: input.evidenceRoot,
        executionRoot: input.executionRoot,
        holder,
        room: input.room ?? PROPOSAL_OFFER_CHARACTERS,
        now: input.now,
      });
      answer =
        "status" in offer
          ? offer
          : {
              status: "offered",
              text: offer.text,
              proposalIds: offer.proposals.map(({ proposalId }) => proposalId),
              shown: () => recordShown(ports, input.evidenceRoot, offer, holder, input.now),
            };
    } finally {
      await storage.close();
    }
  } catch (error) {
    const reason =
      error instanceof UncheckedProposalCheck
        ? error.reason
        : error instanceof DocumentProposalBaseUnresolved
          ? error.code
          : "knowledge_proposal_check_failed";
    const text = await keptUncheckedProposals(input.evidenceRoot, reason, input.now);
    return { status: "unchecked", text, reason };
  }
  // A finished check clears the debt an earlier one left.
  if ((await readProposalGateState(input.evidenceRoot).catch(() => null))?.unchecked != null)
    await updateProposalGateState(input.evidenceRoot, (state) => ({ ...state, unchecked: null }));
  return answer;
}
