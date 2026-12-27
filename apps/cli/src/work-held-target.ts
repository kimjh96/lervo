// pli_c052de13: whether the agent a change leaves a record with is held, so the one who made the
// change hears that the call waits instead of taking silence for an agent that never woke.
import { messageText } from "@lervo/message-catalog";
import {
  holdInForce,
  partyKey,
  type WorkHold,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

/** The hold of the agent the record is now with, when one is in force and it is not the caller. */
export function heldTarget(
  ledger: WorkLedger,
  record: WorkRecord,
  callerAgentId: string,
  now: string,
): WorkHold | null {
  if (record.state !== "open" || record.with.kind !== "agent") return null;
  if (record.with.agentId === callerAgentId) return null;
  const hold = ledger.holds.get(partyKey(record.with));
  return holdInForce(hold, now) ? hold! : null;
}

/** One line saying who is held, why, and until when the call waits. */
export function heldTargetText({ agentId, workspaceId, reason, until }: WorkHold): string {
  const held =
    reason === "limited" && until !== null
      ? { hold: "limitedUntil", resetAt: until }
      : { hold: reason };
  return `${messageText("workHold.call", { agentId, workspaceId, ...held })}\n`;
}
