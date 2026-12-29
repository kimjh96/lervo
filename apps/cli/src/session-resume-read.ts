// Reads the agent's working state that a provider `SessionStart` restores (ADR-0726 decision 0):
// its session checkpoints, the checkout's workstream with its freshness, and its open work.
// Each read is local, and one that fails leaves its section out rather than the block.
import { listAgents } from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";
import { openRecords, loadRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import {
  readSessionCheckpoints,
  type SessionCheckpoint,
  sessionCheckpointDirectory,
} from "./session-checkpoint.js";
import { readSessionNames, sessionNamesDirectory } from "./session-names.js";
import {
  resumeSections,
  type ResumeInput,
  type ShownExchange,
  workstreamFreshness,
} from "./session-resume.js";
import type { SessionAgent } from "./session-agent.js";
import type { StartSection } from "./session-start-sections.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import { terminalWorkContext } from "./terminal-work-context.js";
import { recordedCurrentWorkstream } from "./workstream-first-history.js";
import { readWorkWords, workWordsDirectory } from "./work-words-store.js";

export interface ResumeReadInput {
  readonly sessionId: string;
  readonly source?: ResumeInput["source"];
  readonly agent: SessionAgent | null;
  /** The project's evidence root, where its event store is. */
  readonly root: string;
  /** The checkout the session runs in. */
  readonly worktree: string;
  readonly checkpointDirectory?: string;
  readonly wordsDirectory?: string;
  readonly namesDirectory?: string;
}

/** The words exchanged on each piece of work the lines name, with the team's names for senders. */
async function exchangesOf(
  root: string,
  work: readonly string[],
  directory: string,
): Promise<Map<string, ShownExchange[]>> {
  const itemIds = work.flatMap((line) => /^- (pli_[0-9a-f]{24})\b/u.exec(line)?.[1] ?? []);
  if (itemIds.length === 0) return new Map();
  const names = new Map(
    (await listAgents(root).catch(() => [])).map((agent) => [agent.agentId, agent.displayName]),
  );
  const found = new Map<string, ShownExchange[]>();
  for (const itemId of itemIds) {
    const exchanges = await readWorkWords(itemId, directory);
    if (exchanges.length > 0)
      found.set(
        itemId,
        exchanges.map((exchange) => ({
          from: names.get(exchange.by.agentId) ?? exchange.by.agentId,
          cause: exchange.cause,
          at: exchange.at,
          text: exchange.text,
        })),
      );
  }
  return found;
}

/**
 * The names the session used, and why they do not reach up to the compaction its checkpoint was
 * taken at: the helper that counts them did not start, or could not read or write.
 */
async function namesUpTo(
  compacted: SessionCheckpoint,
  directory: string,
): Promise<Required<Pick<ResumeInput, "names" | "namesMissed">>> {
  // Names are counted for a compaction that takes the instruction, so no other has any to miss.
  if (knowledgeReading(compacted.provider)?.compactionTakesInstruction !== true)
    return { names: [], namesMissed: null };
  const found = await readSessionNames(compacted.sessionId, directory);
  if (found.status !== "read")
    return {
      names: [],
      namesMissed:
        found.status === "absent" ? "session_names_not_counted" : "session_names_unreadable",
    };
  const behind = Date.parse(found.kept.at) < Date.parse(compacted.at);
  return { names: found.kept.names, namesMissed: behind ? "session_names_behind" : null };
}

/** When the agent's open work records last changed. */
function openWorkChanges(
  ledger: ReturnType<typeof readWorkLedger>,
  agentId: string,
): readonly string[] {
  const times: string[] = [];
  for (const record of openRecords(ledger)) {
    const mine =
      record.worker.agentId === agentId ||
      (record.requester.kind === "agent" && record.requester.agentId === agentId);
    const at = ledger.changedAt.get(record.itemId);
    if (mine && at !== undefined) times.push(at);
  }
  return times;
}

export async function readResumeSections(input: ResumeReadInput): Promise<StartSection[] | null> {
  const checkpoints = await readSessionCheckpoints(
    input.checkpointDirectory ?? sessionCheckpointDirectory(),
  ).catch(() => []);
  let workstream: ResumeInput["workstream"] = null;
  let work: string[] = [];
  const storage = await openProjectStorage(input.root).catch(() => null);
  if (storage !== null) {
    try {
      const snapshot = await recordedCurrentWorkstream(storage, input.worktree).catch(() => null);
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
      const own = await terminalWorkContext(storage, input.agent);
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
  const exchanges = await exchangesOf(
    input.root,
    work,
    input.wordsDirectory ?? workWordsDirectory(),
  ).catch(() => new Map<string, ShownExchange[]>());
  // Only an agent's compaction is asked for its summary (ADR-1095), and only it leaves names out.
  const compacted =
    input.source === "compact" && input.agent !== null
      ? checkpoints.find(
          (found) => found.sessionId === input.sessionId && found.trigger === "pre_compact",
        )
      : undefined;
  const names =
    compacted === undefined
      ? null
      : await namesUpTo(compacted, input.namesDirectory ?? sessionNamesDirectory());
  return resumeSections({
    sessionId: input.sessionId,
    ...names,
    exchanges,
    ...(language === undefined ? {} : { language }),
    ...(input.source === undefined ? {} : { source: input.source }),
    agentId: input.agent?.agentId ?? null,
    worktree: input.worktree,
    checkpoints,
    workstream,
    work,
  });
}
