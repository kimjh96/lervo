// ADR-0701: agent memory from work records, written by the command that changes them, with no AI
// call. An entry's text is built only from the record's own fields, never from a turn's words.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type {
  AgentMemoryEntry,
  AgentMemoryEvidence,
  AgentMemoryKind,
} from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "./agent-memory-store.js";

const TEXT_LIMIT = 600;

/** The agent whose memory an entry is, in the conversation it came from. */
export interface WorkMemoryAgent {
  agentId: string;
  workspaceId: string | null;
}

/** What a work record or plan close says, as the entry is built from it. */
export type WorkMemoryChange =
  | {
      /** `lervo work done --commit` without a verdict: the worker's result. */
      kind: "work_done";
      worker: WorkMemoryAgent;
      item: { itemId: string; title: string; doneWhen: string };
      commit: string;
    }
  | {
      /** `lervo work done --problem` on reviewed work: the worker's feedback. */
      kind: "review_problem";
      worker: WorkMemoryAgent;
      reviewerAgentId: string;
      item: { itemId: string; title: string };
      commit: string | null;
    }
  | {
      /** `lervo plan done|cancel|supersede` in an agent's session. */
      kind: "plan_closed";
      closer: WorkMemoryAgent;
      item: { itemId: string; title: string };
      state: "done" | "cancelled" | "superseded";
      reason: string;
      commits: readonly string[];
      tags: readonly string[];
    };

const bounded = (text: string) =>
  [...text.replace(/\s+/gu, " ").trim()].slice(0, TEXT_LIMIT).join("");
const short = (itemId: string) => itemId.slice("pli_".length);

/** The entry `change` writes, or null when it writes none. */
export function workMemoryEntry(change: WorkMemoryChange, now: Date): AgentMemoryEntry | null {
  const planItem = { kind: "plan_item" as const, itemId: change.item.itemId };
  const entry = (
    agent: WorkMemoryAgent,
    kind: AgentMemoryKind,
    subject: string,
    text: string,
    evidence: AgentMemoryEvidence[],
  ): AgentMemoryEntry | null => {
    const bound = bounded(text);
    if (bound === "") return null;
    return {
      schemaVersion: 1,
      agentId: agent.agentId,
      workspaceId: agent.workspaceId,
      subject,
      kind,
      text: bound,
      scope: { paths: [], actions: [] },
      source: { origin: "observed", sessionDigest: null, workDigest: null, evidence },
      anchors: [planItem],
      closesOn: [],
      level: "agent",
      recordedAt: now.toISOString(),
    };
  };
  switch (change.kind) {
    case "work_done":
      return entry(
        change.worker,
        "result",
        `plan/${short(change.item.itemId)}`,
        `${change.item.title}. Finished when: ${change.item.doneWhen}`,
        [{ kind: "commit", sha: change.commit }],
      );
    case "review_problem":
      // The verdict's words stay in the conversation; the entry says only that one was given.
      return entry(
        change.worker,
        "feedback",
        `review/${short(change.item.itemId)}`,
        `${change.reviewerAgentId} found a problem with ${change.commit ?? "the result"} of "${change.item.title}".`,
        change.commit === null ? [planItem] : [{ kind: "commit", sha: change.commit }],
      );
    case "plan_closed": {
      const subject = `plan/${short(change.item.itemId)}`;
      if (change.state !== "done")
        return entry(
          change.closer,
          "decision",
          subject,
          `${change.state === "cancelled" ? "Cancelled" : "Superseded"} "${change.item.title}": ${change.reason}`,
          [planItem],
        );
      return entry(change.closer, "result", subject, `${change.item.title}: ${change.reason}`, [
        planItem,
        ...change.commits.map((sha) => ({ kind: "commit" as const, sha })),
        ...change.tags.map((name) => ({ kind: "tag" as const, name })),
      ]);
    }
  }
}

/**
 * Writes the entry `change` makes. Returns why none was written, or null when one was; the
 * command's own change is already made, so a memory that cannot be written never undoes it.
 */
export async function recordWorkMemory(
  storage: KnowledgeStoreStorage,
  change: WorkMemoryChange,
  checkEvidence: AgentMemoryEvidenceCheck,
  now: Date,
): Promise<string | null> {
  const built = workMemoryEntry(change, now);
  if (built === null) return "no_text";
  try {
    await recordAgentMemory(storage, { entry: built, checkEvidence });
    return null;
  } catch (error) {
    if (error instanceof AgentMemoryError) return error.code;
    throw error;
  }
}
