// pli_c052de13: whether the agent a change leaves a record with is held, so the one who made the
// change hears that the call waits instead of taking silence for an agent that never woke.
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

const WHY: Readonly<Record<WorkHold["reason"], string>> = {
  limited: "its provider's usage limit",
  stopped: "the owner's stop",
  gone: "its conversation was removed or it was retired",
};

/** One line saying who is held, why, and until when the call waits. */
export function heldTargetText(hold: WorkHold): string {
  const until =
    hold.reason === "limited" && hold.until !== null
      ? ` until ${hold.until}, or until one of its turns answers normally`
      : hold.reason === "limited"
        ? " until one of its turns answers normally"
        : " until the owner writes there";
  return `${hold.agentId} in ${hold.workspaceId} is held by ${WHY[hold.reason]}: the record is with it, but its call waits${until}.\n`;
}
