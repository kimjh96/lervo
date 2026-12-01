import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ANCHOR_LIMIT,
  anchorKey,
  type AgentMemoryEntry,
  type AgentMemoryEvidence,
  type Anchor,
  type AnchorState,
} from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
  type StoredAgentMemory,
} from "./agent-memory-store.js";

/**
 * Results Lervo observes itself (ADR-0693): a commitment closes when what it named happens, a
 * merge, a done plan item, or a release tag, and becomes a `result` on the same subject with that
 * anchor as its evidence. Anchors are checked through the shared anchor check, and an anchor it
 * could not check closes nothing.
 */
export type AnchorCheck = (anchors: readonly Anchor[]) => Promise<AnchorState[]>;

/** The evidence a fired anchor is, or null when its state does not fulfil a commitment. */
function fulfilment(state: AnchorState): AgentMemoryEvidence | null {
  if (state.verdict === "unverified") return null;
  const { anchor, now } = state;
  if (anchor.kind === "pull_request" && now.kind === "pull_request")
    return now.pullRequest.state === "merged"
      ? { kind: "pull_request", repository: anchor.repository, number: anchor.number }
      : null;
  if (anchor.kind === "plan_item" && now.kind === "plan_item")
    return now.state === "done" ? { kind: "plan_item", itemId: now.itemId } : null;
  if (anchor.kind === "tag" && now.kind === "tag")
    return now.commit === null ? null : { kind: "tag", name: anchor.name };
  return null;
}

/** The result a fulfilled commitment becomes: its subject and text, the anchor as evidence. */
function closedResult(
  stored: StoredAgentMemory,
  evidence: AgentMemoryEvidence,
  now: Date,
): AgentMemoryEntry {
  return {
    ...stored.entry,
    kind: "result",
    source: {
      origin: "observed",
      sessionDigest: null,
      workDigest: null,
      evidence: [evidence],
    },
    closesOn: [],
    waitsOn: null,
    recordedAt: now.toISOString(),
  };
}

/**
 * Closes the open commitments whose `closesOn` fired, at most `ANCHOR_LIMIT` anchors per call,
 * of one agent when `agentId` names it (the `Stop` gate, ADR-0696) or of every agent. Returns how
 * many closed; one whose result the evidence check refuses stays open.
 */
export async function closeFulfilledCommitments(input: {
  storage: KnowledgeStoreStorage;
  checkAnchors: AnchorCheck;
  checkEvidence: AgentMemoryEvidenceCheck;
  now: Date;
  agentId?: string;
}): Promise<number> {
  const open = (await readAgentMemory(input.storage, input.agentId ?? null)).entries.filter(
    (stored) => stored.entry.kind === "commitment" && stored.entry.closesOn.length > 0,
  );
  const anchors = new Map<string, Anchor>();
  for (const stored of open)
    for (const anchor of stored.entry.closesOn)
      if (anchors.size < ANCHOR_LIMIT) anchors.set(anchorKey(anchor), anchor);
  if (anchors.size === 0) return 0;
  const fired = new Map<string, AgentMemoryEvidence>();
  for (const state of await input.checkAnchors([...anchors.values()])) {
    const evidence = fulfilment(state);
    if (evidence !== null) fired.set(anchorKey(state.anchor), evidence);
  }
  let closed = 0;
  for (const stored of open) {
    const evidence = stored.entry.closesOn
      .map((anchor) => fired.get(anchorKey(anchor)))
      .find((value) => value !== undefined);
    if (evidence === undefined) continue;
    try {
      const recorded = await recordAgentMemory(input.storage, {
        entry: closedResult(stored, evidence, input.now),
        checkEvidence: input.checkEvidence,
      });
      if (recorded.outcome === "recorded") closed += 1;
    } catch (error) {
      if (!(error instanceof AgentMemoryError)) throw error;
    }
  }
  return closed;
}

/**
 * Records a plan item an agent's turn closed `done` as that agent's result, without reading the
 * turn: the plan ledger is the evidence. Returns whether a new version was written.
 */
export async function recordClosedPlanItem(input: {
  storage: KnowledgeStoreStorage;
  agentId: string;
  workspaceId: string | null;
  sessionDigest: string;
  item: { itemId: string; title: string };
  checkEvidence: AgentMemoryEvidenceCheck;
  now: Date;
}): Promise<boolean> {
  const text = [...input.item.title.trim()].slice(0, 600).join("");
  if (text === "") return false;
  const recorded = await recordAgentMemory(input.storage, {
    entry: {
      schemaVersion: 1,
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      subject: `plan/${input.item.itemId.slice("pli_".length)}`,
      kind: "result",
      text,
      scope: { paths: [], actions: [] },
      source: {
        origin: "observed",
        sessionDigest: input.sessionDigest,
        workDigest: null,
        evidence: [{ kind: "plan_item", itemId: input.item.itemId }],
      },
      anchors: [{ kind: "plan_item", itemId: input.item.itemId }],
      closesOn: [],
      level: "agent",
      recordedAt: input.now.toISOString(),
    },
    checkEvidence: input.checkEvidence,
  });
  return recorded.outcome === "recorded";
}
