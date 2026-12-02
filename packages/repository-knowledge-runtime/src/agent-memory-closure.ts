import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { recordAgentMemory, type AgentMemoryEvidenceCheck } from "./agent-memory-store.js";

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
