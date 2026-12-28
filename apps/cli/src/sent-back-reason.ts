// ADR-1060: the words a work was sent back with. The work ledger holds none (ADR-0700), so they are
// looked up in the words kept beside it, which leave after 30 days: a correction whose words are
// gone reads null, never as a correction without a mistake.
import type { WorkCorrection } from "@lervo/repository-knowledge";

import { readWorkWords, workWordsDirectory, type WorkExchange } from "./work-words-store.js";

/**
 * How far from the correction its words may lie. A reviewer's turn gives its verdict and its words
 * within one turn; words further away belong to another exchange.
 */
const SAME_EXCHANGE_MS = 15 * 60 * 1000;

/**
 * What the agent that sent `correction` back said with it: a stated reason before a turn's own
 * words, then the nearest in time. A review holds the words of the verdict on its work, so the
 * work's reviews are read too. Null when none are kept, or when no agent sent it back.
 */
export async function sentBackReason(
  { itemId, reviewIds, byAgentId, at }: WorkCorrection,
  directory: string = workWordsDirectory(),
): Promise<string | null> {
  if (byAgentId === null) return null;
  const kept = await Promise.all([itemId, ...reviewIds].map((id) => readWorkWords(id, directory)));
  const away = (exchange: WorkExchange) => Math.abs(Date.parse(exchange.at) - Date.parse(at));
  const [nearest] = kept
    .flat()
    .filter(
      (exchange) =>
        exchange.by.agentId === byAgentId &&
        exchange.question !== true &&
        exchange.answer !== true &&
        exchange.text.trim() !== "" &&
        away(exchange) < SAME_EXCHANGE_MS,
    )
    .sort(
      (one, other) =>
        Number(other.reason === true) - Number(one.reason === true) || away(one) - away(other),
    );
  return nearest?.text ?? null;
}
