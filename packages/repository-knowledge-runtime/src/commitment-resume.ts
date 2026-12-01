// Event resume's decision (ADR-0696 part 2): which open commitments' waits on a forge event ended,
// so their holders take the event as their next turn. Each wait is decided by the wait function,
// as the `Stop` gate decides it, from the anchor check's states, the observed reviews and comments,
// the resumed records, and the subject's history. It records and delivers nothing: the caller
// records `agent.commitment.resumed` and hands the delivery to the holding session.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryWait, AnchorState } from "@lervo/repository-knowledge";

import { subjectHistory } from "./agent-commitment-history.js";
import {
  commitmentWaitOutcome,
  type ObservedReviewComment,
  type ResumedCommitmentRecord,
} from "./agent-commitment-wait.js";
import { readAgentMemory, type StoredAgentMemory } from "./agent-memory-store.js";
import type { PolledAnchor } from "./forge-poll.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/** A forge event a commitment waits on; `room_answered` is resumed by the room router. */
type ForgeWait = AgentMemoryWait & {
  readonly anchor: NonNullable<AgentMemoryWait["anchor"]>;
};

/** An open commitment waiting on a forge event. */
export interface ForgeWaitingCommitment {
  readonly itemId: string;
  readonly agentId: string;
  /** The conversation the commitment was taken in, where its holder's session works. */
  readonly workspaceId: string | null;
  readonly subject: string;
  readonly wait: ForgeWait;
}

export type ForgeWaits =
  /** The store writes below schema 21: there is no memory, so nothing waits. */
  | { readonly status: "off" }
  /** The store, or a memory item in it, could not be read. */
  | { readonly status: "unreadable" }
  | {
      readonly status: "read";
      readonly waiting: readonly ForgeWaitingCommitment[];
      /** Every item, for the subject histories the decision reads. */
      readonly all: readonly StoredAgentMemory[];
    };

/** Every open commitment that waits on a forge event, across the project's agents. */
export async function forgeWaits(storage: KnowledgeStoreStorage): Promise<ForgeWaits> {
  try {
    if (!agentMemoryWritable(storage)) return { status: "off" };
    const { entries, unreadable } = await readAgentMemory(storage, null);
    if (unreadable.length > 0) return { status: "unreadable" };
    const waiting = entries.flatMap(({ itemId, entry }) => {
      const wait = entry.waitsOn ?? null;
      return entry.kind !== "commitment" || wait === null || wait.anchor === null
        ? []
        : [
            {
              itemId,
              agentId: entry.agentId,
              workspaceId: entry.workspaceId,
              subject: entry.subject,
              wait: wait as ForgeWait,
            },
          ];
    });
    return { status: "read", waiting, all: entries };
  } catch {
    return { status: "unreadable" };
  }
}

/** The anchors one forge poll reads: each waited pull request or tag once. */
export function polledAnchors(waiting: readonly ForgeWaitingCommitment[]): PolledAnchor[] {
  const polled = new Map<string, PolledAnchor>();
  for (const { wait } of waiting) {
    const anchor = wait.anchor;
    if (anchor.kind !== "pull_request" && anchor.kind !== "tag") continue;
    const key = JSON.stringify(anchor);
    const comments = (polled.get(key)?.comments ?? false) || wait.event === "review_commented";
    polled.set(key, { anchor, comments });
  }
  return [...polled.values()];
}

/** A wait's identity across decisions: its item and when it began. */
export const waitKey = (commitment: ForgeWaitingCommitment) =>
  `${commitment.itemId}@${commitment.wait.since}`;

/**
 * Why a `ci_completed` wait stays unchecked whatever a later poll reads: its pull request ended,
 * its commit is gone, or no checks came within 10 minutes. Another commit's checks and a check
 * that did not finish can change on the next read, so those waits are polled again.
 */
const SETTLED_CI_REASONS: ReadonlySet<string> = new Set([
  "pull_request_ended",
  "commit_unknown",
  "no_checks",
]);

/** The `ci_completed` waits a decision left unchecked for a reason no later poll changes. */
export function settledCiWaits(decision: CommitmentResumeDecision): Set<string> {
  return new Set(
    decision.unchecked
      .filter(
        ({ commitment, reason }) =>
          commitment.wait.event === "ci_completed" && SETTLED_CI_REASONS.has(reason),
      )
      .map(({ commitment }) => waitKey(commitment)),
  );
}

/**
 * The waits the next poll still reads: none already resumed after it began, and none among
 * `settled`: `ci_completed` waits left unchecked for good, such as one on a merged pull request,
 * and waits event resume already delivered. With none left, polling stops.
 */
export function pollableWaits(
  waiting: readonly ForgeWaitingCommitment[],
  resumed: readonly ResumedCommitmentRecord[],
  settled: ReadonlySet<string>,
): ForgeWaitingCommitment[] {
  return waiting.filter(
    (commitment) => !alreadyResumed(commitment, resumed) && !settled.has(waitKey(commitment)),
  );
}

/** The oldest `since` of an open `review_commented` wait, or null when none is open. */
export function oldestReviewSince(waiting: readonly ForgeWaitingCommitment[]): string | null {
  const since = waiting
    .filter(({ wait }) => wait.event === "review_commented")
    .map(({ wait }) => wait.since)
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return since[0] ?? null;
}

export interface CommitmentResumeInput {
  readonly storage: KnowledgeStoreStorage;
  readonly waits: Extract<ForgeWaits, { status: "read" }>;
  /** The anchor check's states for the waited anchors, keyed by `anchorKey`. */
  readonly anchorStates: ReadonlyMap<string, AnchorState>;
  readonly resumed: readonly ResumedCommitmentRecord[];
  /** The reviews and comments on a wait's pull request; null when they could not be read. */
  readonly comments: (wait: AgentMemoryWait) => readonly ObservedReviewComment[] | null;
  /** Agents whose sessions record none of their own forge calls. */
  readonly unrecordedAgents: ReadonlySet<string>;
  readonly now: Date;
}

export interface CommitmentResumeDecision {
  /** Waits that ended and have no resumed record yet: each becomes its holder's next turn. */
  readonly ended: readonly ForgeWaitingCommitment[];
  /** Waits that could not be decided, and why; they stay waiting. */
  readonly unchecked: readonly { commitment: ForgeWaitingCommitment; reason: string }[];
}

/** Whether a resumed record already carried this wait's event after it began. */
function alreadyResumed(
  commitment: ForgeWaitingCommitment,
  resumed: readonly ResumedCommitmentRecord[],
): boolean {
  const since = Date.parse(commitment.wait.since);
  return resumed.some(
    (record) =>
      record.itemId === commitment.itemId &&
      record.event === commitment.wait.event &&
      Date.parse(record.occurredAt) > since,
  );
}

/**
 * The waits that ended and still need their resume, and the ones that could not be checked. A
 * subject whose history does not read leaves its waits unchecked, `handoff_chain_unreadable`.
 */
export async function decideCommitmentResumes(
  input: CommitmentResumeInput,
): Promise<CommitmentResumeDecision> {
  const ended: ForgeWaitingCommitment[] = [];
  const unchecked: { commitment: ForgeWaitingCommitment; reason: string }[] = [];
  for (const commitment of input.waits.waiting) {
    if (alreadyResumed(commitment, input.resumed)) continue;
    const history = await subjectHistory(input.storage, commitment.subject, input.waits.all).catch(
      () => null,
    );
    if (history === null) {
      unchecked.push({ commitment, reason: "handoff_chain_unreadable" });
      continue;
    }
    const outcome = commitmentWaitOutcome({
      itemId: commitment.itemId,
      wait: commitment.wait,
      anchorStates: input.anchorStates,
      resumed: input.resumed,
      comments: input.comments(commitment.wait),
      history: history.versions,
      historyComplete: history.complete,
      unrecordedAgents: input.unrecordedAgents,
      now: input.now,
    });
    if (outcome.outcome === "ended") ended.push(commitment);
    else if (outcome.outcome === "unchecked")
      unchecked.push({ commitment, reason: outcome.reason });
  }
  return { ended, unchecked };
}
