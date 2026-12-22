// ADR-0883: whether work the session's agent gave another agent asks for less than the owner's
// words it had received. Both judgments of an agent's written records, the line check and a
// `Stop`, hand them here; each assignment is claimed once in the session's send-back record, so
// neither judges it twice and no tool call makes a call of its own. A narrower one goes back to its
// author at a later tool call. Nothing here ever holds the work.
import { sha256 } from "@lervo/repository-knowledge";
import {
  claimAssignments,
  emptySendBackRecord,
  judgeAssignmentScope,
  ownerWordsTo,
  recordedJudgmentAsk,
  SEND_BACK_LOCK_WAIT_MS,
  settleAssignment,
  updateSendBackRecord,
  type AssignmentScopeOutcome,
  type AssignmentToJudge,
  type OwnerWordsReading,
  type SendBackSession,
  type TurnWrittenRecord,
} from "@lervo/repository-knowledge-runtime";

import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";

export interface AssignmentScopeInput {
  evidenceRoot: string;
  session: SendBackSession;
  /** The agent that wrote the records. */
  agentId: string;
  records: readonly TurnWrittenRecord[];
}

export interface AssignmentScopePorts {
  openAsk: OpenTurnJudgmentAsk;
  /** The owner's words an agent had received by a time (ADR-0882); rejects when none can be read. */
  ownerWords: typeof ownerWordsTo;
  now(): Date;
}

/** Judges what was claimed by a deadline on the `performance.now()` clock. Never rejects. */
export type JudgeClaimedAssignments = (deadline: number) => Promise<void>;

const NOTHING_CLAIMED: JudgeClaimedAssignments = async () => undefined;

const claim = (input: AssignmentScopeInput, made: readonly AssignmentToJudge[], now: Date) =>
  updateSendBackRecord(
    input.evidenceRoot,
    input.session,
    (current) => {
      const record = current ?? emptySendBackRecord(input.session.provider, now);
      const { scopes, claimed } = claimAssignments(record.assignments, made, now);
      return {
        record:
          claimed.length === 0
            ? null
            : { ...record, assignments: scopes, updatedAt: now.toISOString() },
        result: claimed,
      };
    },
    { waitMs: SEND_BACK_LOCK_WAIT_MS },
  );

const settle = (
  input: AssignmentScopeInput,
  itemId: string,
  outcome: AssignmentScopeOutcome,
  now: Date,
) =>
  updateSendBackRecord(
    input.evidenceRoot,
    input.session,
    (current) => ({
      record:
        current?.assignments === undefined
          ? null
          : {
              ...current,
              assignments: settleAssignment(current.assignments, itemId, outcome, now),
              updatedAt: now.toISOString(),
            },
      result: undefined,
    }),
    { waitMs: SEND_BACK_LOCK_WAIT_MS },
  );

/**
 * Claims the assignments among `records` no judgment claimed before and reads the owner's words
 * each author had by then, so the calls that follow read nothing of the session. Never rejects: an
 * assignment whose claim could not be written is in no session's record, and the report counts it
 * from the work ledger unless a later judgment claims it.
 */
export async function claimAssignmentScopes(
  input: AssignmentScopeInput,
  ports: AssignmentScopePorts,
): Promise<JudgeClaimedAssignments> {
  const made = input.records.flatMap(({ title, doneWhen, assignment }) =>
    assignment === undefined ? [] : [{ ...assignment, title, doneWhen }],
  );
  if (made.length === 0) return NOTHING_CLAIMED;
  const claimed = await claim(input, made, ports.now()).catch(() => []);
  if (claimed.length === 0) return NOTHING_CLAIMED;
  const read = await Promise.all(
    claimed.map(async (assignment) => ({
      assignment,
      words: await ports
        .ownerWords(input.evidenceRoot, {
          agentId: input.agentId,
          through: new Date(assignment.createdAt),
          now: ports.now(),
        })
        .catch(() => null),
    })),
  );
  return (deadline) => judge(input, ports, read, deadline).catch(() => undefined);
}

async function judge(
  input: AssignmentScopeInput,
  ports: AssignmentScopePorts,
  read: readonly { assignment: AssignmentToJudge; words: OwnerWordsReading | null }[],
  deadline: number,
): Promise<void> {
  const { provider, providerSessionId } = input.session;
  const bound = await ports.openAsk(provider, deadline, "strong");
  const ask = recordedJudgmentAsk({
    root: input.evidenceRoot,
    ask: bound.ask,
    call: {
      source: "assignment_scope",
      ...bound.judge,
      sessionDigest: sha256(providerSessionId),
      turnKey: null,
      wordsEnd: Math.max(...input.records.map((record) => record.at)),
    },
    now: ports.now,
  });
  await Promise.all(
    read.map(async ({ assignment, words }) => {
      const outcome: AssignmentScopeOutcome =
        words === null
          ? { result: "unchecked", reason: "owner_words_unreadable" }
          : await judgeAssignmentScope({
              assignment,
              otherAssignments: assignment.others,
              words,
              ask,
            });
      // An outcome that could not be written leaves the claim, which a report counts unchecked.
      await settle(input, assignment.itemId, outcome, ports.now()).catch(() => undefined);
    }),
  );
}

/**
 * How a `Stop` judges the work its turn gave out, by its judgment's deadline; null for a session
 * that is no agent's. What the line check claimed is not judged again.
 */
export function stopAssignmentScopes(
  input: SendBackSession & { evidenceRoot: string },
  agent: { agentId: string } | null,
  ports: AssignmentScopePorts,
  deadline: number,
): ((records: readonly TurnWrittenRecord[]) => Promise<void>) | null {
  if (agent === null) return null;
  const { evidenceRoot, provider, providerSessionId } = input;
  const session = { provider, providerSessionId };
  return async (records) => {
    const judgeClaimed = await claimAssignmentScopes(
      { evidenceRoot, session, agentId: agent.agentId, records },
      ports,
    );
    await judgeClaimed(deadline);
  };
}
