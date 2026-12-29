// ADR-0854 at `Stop`: what a `Stop`'s judgment sends back, and what it leaves to the send-back.
// A violation the hold does not name goes into the session's send-back record, whatever its rule,
// and goes back at the session's next tool call; a break the record already carries is never held
// again, so one break is told once, by whichever path reached it first. A send-back not yet
// delivered carries only its own break: it reaches the agent at the next tool call, after the turn
// ends, so a later break of its rule is still held.
import {
  judgedTurnWords,
  sendBackCarries,
  type OwnerRuleTurnJudgment,
  type PromiseWork,
  type RuleSendBackRecord,
  type RuleSendBackTurnPart,
  type TurnJudgmentEntry,
  type TurnJudgmentViolation,
} from "@lervo/repository-knowledge-runtime";

import type { CountedOnly } from "./turn-judgment-hold.js";
import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import type { TurnJudgmentStopInput } from "./turn-judgment-stop.js";

/**
 * The session's send-back record as a `Stop` reads it before it holds. A record that cannot be
 * read carries nothing, so the hold names what it would name without it: a break may then be
 * told twice, never not at all.
 */
export function sessionSendBacks(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<RuleSendBackRecord | null> {
  return ports
    .sendBacks(input.evidenceRoot, {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
    })
    .catch(() => null);
}

/** `countedOnly`, and every break `record` already carries: neither is held. */
export function heldUnlessSentBack(
  record: RuleSendBackRecord | null,
  countedOnly: CountedOnly,
): CountedOnly {
  return (violation, place) =>
    countedOnly(violation, place) ||
    (record?.sendBacks.some((item) => sendBackCarries(item, violation, place)) ?? false);
}

/**
 * Sends back what a recorded judgment of `entry` found: `send`, the violations no hold named.
 * `rules` are the rules it judged, each with its text, which the send-back quotes. `stretch` is
 * the part's words as the entry records them. A send-back that could not be written leaves the
 * violation on the entry, where the violations report finds it unsent.
 */
export async function sendBackRecorded(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  judged: {
    entry: TurnJudgmentEntry;
    part: RuleSendBackTurnPart;
    stretch: { path: string; start: number; end: number } | null;
    rules: readonly { ruleId: string; text: string }[];
    judgment: OwnerRuleTurnJudgment;
    send: readonly TurnJudgmentViolation[];
    /** The records its promises were judged against (ADR-1118). */
    work: PromiseWork | null;
  },
): Promise<void> {
  await ports.sendBack(
    input.evidenceRoot,
    judged.entry,
    judgedTurnWords({ ...judged, now: ports.now() }),
  );
}
