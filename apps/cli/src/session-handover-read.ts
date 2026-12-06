// Reads what the handover block of a provider `SessionStart` shows (ADR-0726 decision 0): the
// session checkpoints, the checkout's workstream with its freshness, and the agent's open work.
// Each read is local, and one that fails leaves its section out rather than the block.
import { openProjectStorage } from "@lervo/project-storage";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { readSessionCheckpoints, sessionCheckpointDirectory } from "./session-checkpoint.js";
import { handoverBlock, type HandoverInput, workstreamFreshness } from "./session-handover.js";
import type { SessionAgent } from "./session-agent.js";
import { terminalWorkContext } from "./terminal-work-context.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

export interface HandoverReadInput {
  readonly sessionId: string;
  readonly agent: SessionAgent | null;
  /** The project's evidence root, where its event store is. */
  readonly root: string;
  /** The checkout the session runs in. */
  readonly worktree: string;
  readonly checkpointDirectory?: string;
}

/** When the agent's open work records last changed. */
function openWorkChanges(
  ledger: ReturnType<typeof readWorkLedger>,
  agentId: string,
): readonly string[] {
  const times: string[] = [];
  for (const record of ledger.records.values()) {
    if (record.state !== "open") continue;
    const mine =
      record.worker.agentId === agentId ||
      (record.requester.kind === "agent" && record.requester.agentId === agentId);
    const at = ledger.changedAt.get(record.itemId);
    if (mine && at !== undefined) times.push(at);
  }
  return times;
}

export async function readHandoverBlock(input: HandoverReadInput): Promise<string | null> {
  const checkpoints = await readSessionCheckpoints(
    input.checkpointDirectory ?? sessionCheckpointDirectory(),
  ).catch(() => []);
  let workstream: HandoverInput["workstream"] = null;
  let work: string[] = [];
  const storage = await openProjectStorage(input.root).catch(() => null);
  if (storage !== null) {
    try {
      const snapshot = await verifiedCurrentWorkstream(storage, input.worktree).catch(() => null);
      const changes =
        input.agent === null
          ? []
          : (() => {
              try {
                return openWorkChanges(readWorkLedger(storage), input.agent.agentId);
              } catch {
                return [];
              }
            })();
      if (snapshot !== null)
        workstream = {
          snapshot,
          freshness: await workstreamFreshness(input.worktree, snapshot, changes),
        };
      const own = terminalWorkContext(storage, input.agent);
      work = [...(own.headline === null ? [] : [own.headline]), ...own.lines];
    } finally {
      await storage.close();
    }
  }
  return handoverBlock({
    sessionId: input.sessionId,
    agentId: input.agent?.agentId ?? null,
    worktree: input.worktree,
    checkpoints,
    workstream,
    work,
  });
}
