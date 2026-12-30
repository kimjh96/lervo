// ADR-0747: the turn judgment is given one requirement of Lervo's own beside the owner rules, that
// every promise in the agent's last message has an open work record covering it. It is given only
// where the session's agent and its open records are known; a turn whose records cannot be read is
// left unchecked, never judged against none.
import {
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
  type OwnerRuleTurnEvidence,
} from "@lervo/repository-knowledge";
import {
  workOpenAtTurnEnd,
  type PromiseWork,
  type TurnPromiseWorkItem,
} from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import type { TurnJudgmentRule } from "./turn-judgment-rules.js";

/**
 * `skip`: the turn is not judged for promises, because no agent with a conversation ran it or the
 * repository keeps no work records. `unreadable`: it is, and its records could not be read. `read`
 * holds the records open now and, for turns judged after they ended, those closed since.
 */
export type TurnPromiseWork =
  | { status: "skip" }
  | { status: "read"; openWork: TurnPromiseWorkItem[]; through: number | null }
  | { status: "unreadable" };

/**
 * The agent's records, with those closed after `since` for a Stop after a hold that judges its own
 * turn whole again (ADR-0796): no Stop judges an earlier turn, so a first Stop passes none.
 */
export async function turnPromiseWork(
  ports: Pick<TurnJudgmentStopPorts, "openWork">,
  evidenceRoot: string,
  agent: { agentId: string; conversationId: string | null } | null,
  since: string | null = null,
): Promise<TurnPromiseWork> {
  if (!agent?.conversationId) return { status: "skip" };
  try {
    const read = await ports.openWork(
      evidenceRoot,
      { agentId: agent.agentId, conversationId: agent.conversationId },
      since,
    );
    return read === null
      ? { status: "skip" }
      : { status: "read", openWork: read.records, through: read.through };
  } catch {
    return { status: "unreadable" };
  }
}

/** The records a turn that ended at `endedAt` was judged with, as its send-back keeps them. */
export function judgedPromiseWork(
  work: TurnPromiseWork,
  agent: { agentId: string } | null,
  endedAt: string,
): PromiseWork | null {
  if (work.status !== "read" || work.through === null || agent === null) return null;
  return { agentId: agent.agentId, endedAt, through: work.through };
}

/** Lets a turn's hold text and record name the requirement as they name an owner rule. */
export function addPromiseRequirement(
  byId: Map<string, TurnJudgmentRule>,
  work: TurnPromiseWork,
): void {
  if (work.status !== "skip") byId.set(TURN_PROMISE_REQUIREMENT_ID, TURN_PROMISE_REQUIREMENT);
}

/**
 * The rules and open work one turn is judged with. `add`: the requirement is given although the
 * turn did not record it, as for a turn judged for the first time. `endedAt`: the end of a held turn
 * judged whole again, so it is judged against the records open then; null for the turn ending now. Open work is null,
 * which leaves the turn `unchecked` (`work_unreadable`), only when the requirement is given and its
 * records could not be read.
 */
export function promiseJudged(
  rules: readonly TurnJudgmentRule[],
  work: TurnPromiseWork,
  add: boolean,
  endedAt: string | null = null,
): { rules: TurnJudgmentRule[]; openWork: OwnerRuleTurnEvidence["openWork"] | null } {
  const owner = rules.filter((rule) => rule.ruleId !== TURN_PROMISE_REQUIREMENT_ID);
  const openWork = work.status === "read" ? workOpenAtTurnEnd(work.openWork, endedAt) : null;
  if (work.status === "skip" || (!add && owner.length === rules.length))
    return { rules: owner, openWork: openWork ?? [] };
  return { rules: [...owner, TURN_PROMISE_REQUIREMENT], openWork };
}
