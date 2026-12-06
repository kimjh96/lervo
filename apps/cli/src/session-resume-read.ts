// Reads the agent's working state that a provider `SessionStart` restores (ADR-0726 decision 0):
// its session checkpoints, the checkout's workstream with its freshness, and its open work.
// Each read is local, and one that fails leaves its section out rather than the block.
import { openProjectStorage } from "@lervo/project-storage";
import { loadRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { readSessionCheckpoints, sessionCheckpointDirectory } from "./session-checkpoint.js";
import { resumeBlock, type ResumeInput, workstreamFreshness } from "./session-resume.js";
import type { SessionAgent } from "./session-agent.js";
import { terminalWorkContext } from "./terminal-work-context.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

export interface ResumeReadInput {
  readonly sessionId: string;
  readonly source?: ResumeInput["source"];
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

export async function readResumeBlock(input: ResumeReadInput): Promise<string | null> {
  const checkpoints = await readSessionCheckpoints(
    input.checkpointDirectory ?? sessionCheckpointDirectory(),
  ).catch(() => []);
  let workstream: ResumeInput["workstream"] = null;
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
  // The owner's rule sets the conversation's language in the policy; an unreadable one is English.
  const language = await loadRepositoryKnowledgePolicy(input.worktree).then(
    (policy) => policy.conversation?.language,
    () => undefined,
  );
  return resumeBlock({
    sessionId: input.sessionId,
    ...(language === undefined ? {} : { language }),
    ...(input.source === undefined ? {} : { source: input.source }),
    agentId: input.agent?.agentId ?? null,
    worktree: input.worktree,
    checkpoints,
    workstream,
    work,
  });
}
