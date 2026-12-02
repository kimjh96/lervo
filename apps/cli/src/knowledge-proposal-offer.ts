// Offering stored document proposals (ADR-0687, delivery.md "Proposals for repository
// documents"). At the commit gate and at a prompt, an agent session whose branch or index touches a
// document with a proposal pending on the base branch is offered it once, merged three ways with
// what it holds, and a commit that brought a proposal to the base branch settles it as `applied`.
// A check that cannot finish says so and is kept as Lervo debt; it never passes (rule_71ba2fb3).
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  committedDocuments,
  DocumentProposalBaseUnresolved,
  inspectDocumentProposals,
  knowledgeStoreWritable,
  readDocumentProposalContent,
  readKnowledgeStore,
  recordDocumentProposalOffered,
  settleAppliedDocumentProposal,
  documentProposalOffered,
  type TimedDocumentProposal,
} from "@lervo/repository-knowledge-runtime";

import { providerSessionDigest } from "./hosted-session-events.js";
import {
  branchChangedPaths,
  lastCommitOf,
  mergeThreeWays,
  stagedBytes,
  stagedPaths,
  type ThreeWayMerge,
} from "./knowledge-proposal-git.js";
import {
  readProposalGateState,
  updateProposalGateState,
  withUncheckedGate,
} from "./knowledge-proposal-state.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";

export type ProposalOfferAnswer =
  | { status: "none" }
  | { status: "offered"; text: string; proposalIds: string[] }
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

const NONE: ProposalOfferAnswer = { status: "none" };

class UncheckedProposalCheck extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** The text of a check that did not finish: nothing was offered, and nothing passed as checked. */
export function uncheckedProposalText(reason: string): string {
  return `Lervo could not check stored document proposals for this change (${reason}). None was offered, and the check is kept as Lervo debt until one finishes; \`lervo knowledge proposal list\` shows what waits.`;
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
  proposals: readonly (TimedDocumentProposal & { committedHash: string | null })[];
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
      proposal.committedHash === proposal.contentHash ||
      (application !== undefined && proposal.committedHash === application.appliedHash);
    if (!applied) continue;
    const commitSha = await lastCommitOf(input.executionRoot, proposal.path, input.baseRef);
    if (commitSha === null) continue;
    await settleAppliedDocumentProposal(input.storage, {
      proposal,
      sessionDigest: input.sessionDigest,
      commitSha,
      now: input.now,
    });
    settled.push(proposal.itemId);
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
  proposal: TimedDocumentProposal,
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
    await stagedBytes(executionRoot, proposal.path),
    theirs === null ? null : Buffer.from(theirs),
  );
}

function offerText(
  offers: readonly { proposal: TimedDocumentProposal; merge: ThreeWayMerge }[],
): string {
  const lines = offers.map(({ proposal, merge }) => {
    const how =
      merge.status === "clean"
        ? `applies cleanly over what you staged: \`lervo knowledge proposal apply ${proposal.proposalId}\` writes it into the working tree`
        : "conflicts with what you staged: apply it by hand, or decline it";
    return `- ${proposal.path} (${proposal.kinds.join(", ")}, stored ${proposal.storedAt}) ${how}.`;
  });
  return [
    "Lervo holds reviewed proposals for documents this change touches (ADR-0687). Apply each as a separate commit in this pull request, or decline it with `lervo knowledge proposal decline <id> --reason out_of_scope|incorrect|superseded`:",
    ...lines,
  ].join("\n");
}

async function offerWithStore(input: {
  storage: KnowledgeStoreStorage;
  evidenceRoot: string;
  executionRoot: string;
  sessionDigest: string;
  now: Date;
  deadline?: number;
}): Promise<ProposalOfferAnswer> {
  const { storage } = input;
  if (knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) !== "store")
    return NONE;
  // Recording what the gate did needs the store's writer; without it nothing may pass as checked.
  if (!knowledgeStoreWritable(storage))
    throw new UncheckedProposalCheck("knowledge_writer_upgrade_pending");
  const { baseRef, proposals } = await inspectDocumentProposals(storage, input.executionRoot);
  const settled = await settleApplied({ ...input, baseRef, proposals });
  // What the pull request touches: the branch's changes since its base, in whatever commit form
  // they were made, and what is staged now.
  const touched = new Set([
    ...(await branchChangedPaths(input.executionRoot, baseRef)),
    ...(await stagedPaths(input.executionRoot)),
  ]);
  const candidates = proposals.filter(
    (proposal) =>
      proposal.pending && !settled.includes(proposal.itemId) && touched.has(proposal.path),
  );
  // A proposal the branch already holds, as itself or as the merge `apply` wrote, is applied there
  // and only waits for its pull request to land, so it is not offered again.
  const onBranch = await committedDocuments(
    input.executionRoot,
    candidates.map((proposal) => proposal.path),
  );
  const applications = (await readProposalGateState(input.evidenceRoot)).applications;
  const offers: { proposal: TimedDocumentProposal; merge: ThreeWayMerge }[] = [];
  for (const proposal of candidates) {
    const bytes = onBranch.get(proposal.path);
    const branchHash = bytes === undefined ? null : sha256(bytes);
    if (
      branchHash === proposal.contentHash ||
      applications.some(
        (item) =>
          item.itemId === proposal.itemId &&
          item.itemContentHash === proposal.itemContentHash &&
          item.appliedHash === branchHash,
      )
    )
      continue;
    if (documentProposalOffered(storage, proposal, input.sessionDigest)) continue;
    offers.push({ proposal, merge: await merged(storage, input.executionRoot, proposal) });
  }
  // Recorded only once every merge finished and while someone still waits for the answer, so an
  // offer is never recorded that nobody is shown.
  if (input.deadline !== undefined && performance.now() >= input.deadline)
    throw new UncheckedProposalCheck("knowledge_proposal_check_timed_out");
  for (const { proposal } of offers)
    recordDocumentProposalOffered(storage, proposal, input.sessionDigest, input.now);
  if (offers.length === 0) return NONE;
  return {
    status: "offered",
    text: offerText(offers),
    proposalIds: offers.map(({ proposal }) => proposal.proposalId),
  };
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
  ports?: ProposalOfferPorts;
  /** When the caller stops waiting for the answer (`performance.now()`); later nothing is offered. */
  deadline?: number;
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
      answer = await offerWithStore({
        storage,
        evidenceRoot: input.evidenceRoot,
        executionRoot: input.executionRoot,
        sessionDigest: providerSessionDigest(input.provider, input.providerSessionId),
        now: input.now,
        ...(input.deadline === undefined ? {} : { deadline: input.deadline }),
      });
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
    await updateProposalGateState(input.evidenceRoot, (state) =>
      withUncheckedGate(state, reason, input.now),
    ).catch(() => undefined);
    return { status: "unchecked", text: uncheckedProposalText(reason), reason };
  }
  // A finished check clears the debt an earlier one left.
  if ((await readProposalGateState(input.evidenceRoot).catch(() => null))?.unchecked != null)
    await updateProposalGateState(input.evidenceRoot, (state) => ({ ...state, unchecked: null }));
  return answer;
}
