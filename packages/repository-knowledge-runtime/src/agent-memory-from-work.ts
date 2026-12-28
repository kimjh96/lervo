// ADR-0701 and ADR-0885: agent memory from work, written by what changes or reads it, with no AI
// call: a closed plan item's reason, the reason a review sent work back for, and a check that failed
// on a pushed commit (ADR-0896).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_TEXT_LIMIT,
  lessonScope,
  sentBackLessons,
  type AgentMemoryEntry,
  type AgentMemoryEvidence,
  type AgentMemoryKind,
  type SentBackWork,
} from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "./agent-memory-store.js";

/** The agent whose memory an entry is, in the conversation it came from. */
export interface WorkMemoryAgent {
  agentId: string;
  workspaceId: string | null;
}

/** What a review's verdict or plan close says, as its entries are built from it. */
export type WorkMemoryChange =
  | {
      /** The reason of `lervo work done --problem` or `return --reason`, for the work's author. */
      kind: "sent_back";
      author: WorkMemoryAgent;
      work: SentBackWork;
      /** Every file the reason is about; the entry bounds them itself (`lessonScope`). */
      paths: readonly string[];
    }
  | {
      /** A check that failed on a commit the agent pushed. */
      kind: "check_failed";
      agent: WorkMemoryAgent;
      commit: string;
      lesson: { subject: string; text: string };
      /** Every file the failure is about, as for a reason. */
      paths: readonly string[];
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
  [...text.replace(/\s+/gu, " ").trim()].slice(0, AGENT_MEMORY_TEXT_LIMIT).join("");
const short = (itemId: string) => itemId.slice("pli_".length);

/** The entries `change` writes; none when it says nothing. */
export function workMemoryEntries(change: WorkMemoryChange, now: Date): AgentMemoryEntry[] {
  const entry = (
    agent: WorkMemoryAgent,
    kind: AgentMemoryKind,
    subject: string,
    text: string,
    from: {
      evidence: AgentMemoryEvidence[];
      paths?: readonly string[];
      anchors?: AgentMemoryEntry["anchors"];
    },
  ): AgentMemoryEntry[] =>
    text === ""
      ? []
      : [
          {
            schemaVersion: 1,
            agentId: agent.agentId,
            workspaceId: agent.workspaceId,
            subject,
            kind,
            text,
            scope: { ...lessonScope(from.paths ?? []), actions: [] },
            source: {
              origin: "observed",
              sessionDigest: null,
              workDigest: null,
              evidence: from.evidence,
            },
            anchors: from.anchors ?? [],
            closesOn: [],
            level: "agent",
            recordedAt: now.toISOString(),
          },
        ];
  switch (change.kind) {
    case "sent_back": {
      const { itemId, reviewed, commit } = change.work;
      // Both records are evidence, not anchors: an anchor would mark the lesson stale as soon as
      // its record closes. The reviewed one is what the effects of that work's entries read.
      const evidence: AgentMemoryEvidence[] = [
        { kind: "plan_item", itemId },
        ...(reviewed === null ? [] : [{ kind: "plan_item" as const, itemId: reviewed }]),
        ...(commit === null ? [] : [{ kind: "commit" as const, sha: commit }]),
      ];
      return sentBackLessons(change.work).flatMap(({ subject, text }) =>
        entry(change.author, "feedback", subject, text, { evidence, paths: change.paths }),
      );
    }
    case "check_failed":
      return entry(change.agent, "feedback", change.lesson.subject, change.lesson.text, {
        evidence: [{ kind: "commit", sha: change.commit }],
        paths: change.paths,
      });
    case "plan_closed": {
      const planItem = { kind: "plan_item" as const, itemId: change.item.itemId };
      const subject = `plan/${short(change.item.itemId)}`;
      if (change.state !== "done")
        return entry(
          change.closer,
          "decision",
          subject,
          bounded(
            `${change.state === "cancelled" ? "Cancelled" : "Superseded"} "${change.item.title}": ${change.reason}`,
          ),
          { evidence: [planItem], anchors: [planItem] },
        );
      return entry(
        change.closer,
        "result",
        subject,
        bounded(`${change.item.title}: ${change.reason}`),
        {
          evidence: [
            planItem,
            ...change.commits.map((sha) => ({ kind: "commit" as const, sha })),
            ...change.tags.map((name) => ({ kind: "tag" as const, name })),
          ],
          anchors: [planItem],
        },
      );
    }
  }
}

/**
 * Writes the entries `change` makes. Returns why one was not written, or null when all were; the
 * command's own change is already made, so a memory that cannot be written never undoes it.
 */
export async function recordWorkMemory(
  storage: KnowledgeStoreStorage,
  change: WorkMemoryChange,
  checkEvidence: AgentMemoryEvidenceCheck,
  now: Date,
): Promise<string | null> {
  const built = workMemoryEntries(change, now);
  if (built.length === 0) return "no_text";
  try {
    for (const entry of built) await recordAgentMemory(storage, { entry, checkEvidence });
    return null;
  } catch (error) {
    if (error instanceof AgentMemoryError) return error.code;
    throw error;
  }
}
