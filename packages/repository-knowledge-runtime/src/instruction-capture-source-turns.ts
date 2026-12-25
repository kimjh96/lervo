// Which owner messages a queued capture rests on, each with when the owner said it (ADR-0702), so
// the later-words rule compares a rule with the owner's newer words by their times.
import { exchangeOf } from "./instruction-capture-exchange.js";
import { findOwnerTurnByMessageId } from "./instruction-capture-owner-turn.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import type { RuleSourceTurn } from "./instruction-capture-rule-source.js";

/**
 * The owner's messages a rule came from, each with when the owner said it. A cycle assesses only
 * the owner's words: a numbered message, with when the owner sent it, or a submitted rule's
 * messages, which name their numbers and are found again among the owner's kept turns, since a
 * submitted rule may be queued days after them. A message no longer kept has no known time, and
 * never counts as the latest. A submitted rule without numbers was confirmed at a terminal.
 */
export async function sourceTurns(
  root: string,
  capture: QueuedInstructionCapture,
  now: Date,
): Promise<RuleSourceTurn[]> {
  // ADR-0702: an exchange's rule rests on each of its messages, each said at its own time.
  const exchange = exchangeOf(capture);
  if (exchange !== undefined)
    return [...exchange.earlier, capture].map((message) => ({
      turn: message.ownerTurn,
      precedingAgentTurn: message.precedingAgentTurn,
      via: "app" as const,
      messageId: message.messageId ?? null,
      saidAt: message.saidAt ?? message.enqueuedAt,
    }));
  const ids = capture.messageIds ?? (capture.messageId === undefined ? [] : [capture.messageId]);
  const whole = { turn: capture.ownerTurn, precedingAgentTurn: capture.precedingAgentTurn };
  if (ids.length === 0)
    return [{ ...whole, via: "terminal", messageId: null, saidAt: capture.enqueuedAt }];
  if (capture.retained !== true)
    return [
      { ...whole, via: "app", messageId: ids[0]!, saidAt: capture.saidAt ?? capture.enqueuedAt },
    ];
  const kept = await Promise.all(ids.map((id) => findOwnerTurnByMessageId(root, id, now)));
  // One message is the queued text itself, so its number is right whether or not it is kept.
  if (ids.length === 1)
    return [{ ...whole, via: "app", messageId: ids[0]!, saidAt: kept[0]?.recordedAt ?? null }];
  if (kept.every((turn) => turn !== null))
    return kept.map((turn) => ({
      turn: turn!.turn,
      precedingAgentTurn: turn!.precedingAgentTurn,
      via: "app",
      messageId: turn!.messageId!,
      saidAt: turn!.recordedAt,
    }));
  // Messages past their seven days: from the app, and a wrong number is worse than none.
  return [{ ...whole, via: "app", messageId: null, saidAt: null }];
}
