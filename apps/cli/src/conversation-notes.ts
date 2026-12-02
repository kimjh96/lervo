// An agent's own note after it gave the result of its work (Lervo ADE rooms, "Memory from
// conversation"; ADR-0648, ADR-0700): what it learned or decided, in its own words from the last
// message of that turn, attested by the change of the record that holds the result. The note is
// written off the turn's answer path and bounded in time, and a failure writes nothing.
import { conversationNoteSubject } from "@lervo/agent-organization";
import { listAgents } from "@lervo/agent-workforce";
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import type { WorkChange } from "@lervo/repository-knowledge";

import { contextProjection, promoteAgentContext } from "./agent-context-promotion.js";
import { clipAtWord, ownWords } from "./conversation-note-text.js";

/** How long a note lasts. */
const NOTE_DAYS = 30;
/** How long a note may take before the room stops waiting for it. */
const NOTE_DEADLINE_MS = 10_000;
/** The changes read to find the result, newest first; it is the turn's own, so among the newest. */
const READ_CHANGES = 500;

/** What the core knows when a turn that gave a result ends. */
export interface ConversationNote {
  readonly repositoryRoot: string;
  /** The agent that gave the result, whose note this is. */
  readonly agentId: string;
  readonly workspaceId: string;
  /** The work the result is of. */
  readonly itemId: string;
  /** The last message the agent published in the turn. */
  readonly text: string;
}

/**
 * `empty` is a message with no words of the agent's own once its code and quotes are dropped; it
 * writes nothing.
 */
export type ConversationNoteOutcome = "recorded" | "inactive" | "unavailable" | "empty";

/** The note's words: the agent's own words in the message, cut at a word within the limit. */
export function noteSummary(text: string): string {
  return clipAtWord(ownWords(text));
}

function within<T>(work: Promise<T>, deadlineMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("conversation_note_deadline")), deadlineMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** The newest change in which the agent gave this work's result. */
function resultChange(storage: ProjectStorage, note: ConversationNote) {
  const { events } = storage;
  const types = ["plan.work.changed"];
  const newest = events.listNewestFirst?.({ types, limit: READ_CHANGES }) ?? [];
  return newest.find(({ payload }) => {
    const { record, by } = payload as unknown as WorkChange;
    return (
      record.itemId === note.itemId &&
      record.result !== null &&
      [by, record.worker].every(
        (party) =>
          party.kind === "agent" &&
          party.agentId === note.agentId &&
          party.workspaceId === note.workspaceId,
      )
    );
  });
}

/**
 * Records the note, or nothing where work records are not active. It never throws: no result that
 * attests it, a busy store, or the deadline answers `unavailable`.
 */
export async function writeConversationNote(
  note: ConversationNote,
  now = new Date(),
): Promise<ConversationNoteOutcome> {
  const summary = noteSummary(note.text);
  if (summary.length === 0) return "empty";
  try {
    const subjectKey = conversationNoteSubject(note.workspaceId, note.itemId);
    const storage = await openProjectStorage(note.repositoryRoot);
    let result: ReturnType<typeof resultChange>;
    let earlier: string | undefined;
    try {
      if ((storage.writableEventSchemaVersion ?? 1) < workRecordEventSchemaVersion)
        return "inactive";
      result = resultChange(storage, note);
      const agents = await listAgents(note.repositoryRoot);
      earlier = contextProjection(storage, agents, note.agentId).entries.find(
        (entry) => entry.status === "active" && entry.subjectKey === subjectKey,
      )?.contextEntryId;
    } finally {
      await storage.close();
    }
    if (result === undefined) return "unavailable";
    await within(
      promoteAgentContext(note.repositoryRoot, {
        agentId: note.agentId,
        layer: "work",
        memoryKind: "conversation_note",
        subjectKey,
        retrievalTerms: ["conversation note"],
        confidence: "medium",
        sensitivity: "internal",
        source: { kind: "event", sourceId: result.eventId, contentHash: result.eventHash },
        reviewEventId: result.eventId,
        summary,
        expiresAt: new Date(now.getTime() + NOTE_DAYS * 86_400_000).toISOString(),
        ...(earlier === undefined ? {} : { supersedes: earlier }),
        now,
      }),
      NOTE_DEADLINE_MS,
    );
    return "recorded";
  } catch {
    return "unavailable";
  }
}
