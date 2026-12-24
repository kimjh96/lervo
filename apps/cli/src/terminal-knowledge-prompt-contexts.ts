// Which hook context each waiting prompt's ending came in (ADR-0931). Prompts queued while a tool
// runs have all their hooks answered before any of their contexts is written, so a context's place
// alone does not name its prompt. Each context is given to one prompt at most.
import type { PendingKnowledgeObservation } from "./terminal-knowledge-pending-observations.js";
import type { TranscriptContexts } from "./terminal-knowledge-transcript.js";

/** Whether a delivery is a prompt's ending: one made for no call that carries the ending's rules. */
export const endsPrompt = (entry: PendingKnowledgeObservation): boolean =>
  entry.endingRules !== undefined && entry.toolUseId === undefined;

export interface PromptContexts {
  /** The context each prompt's ending came in; a prompt with none is absent. */
  contexts: ReadonlyMap<PendingKnowledgeObservation, string>;
  /** The prompts no later line can change: the model has answered them, or a later one. */
  answered: ReadonlySet<PendingKnowledgeObservation>;
}

/**
 * Pairs the prompts of one transcript with the contexts prompt hooks gave. Contexts are written in
 * the order of their prompts, each after the place its prompt's hook saw, so going back from the
 * last one, each belongs to the latest prompt before those already paired that it can be of. When
 * several prompts carried the same rules and one context is missing, the count is right and the
 * earliest prompt that fits is the one without.
 */
export function pairPromptContexts(
  prompts: readonly PendingKnowledgeObservation[],
  transcript: Pick<TranscriptContexts, "promptContexts" | "repliedAt"> | null,
  /** Whether `text` holds one of the rules that end this prompt's answer, whole. */
  carriesEnding: (entry: PendingKnowledgeObservation, text: string) => boolean,
): PromptContexts {
  const ordered = prompts
    .filter(endsPrompt)
    .sort((a, b) => Date.parse(a.deliveredAt) - Date.parse(b.deliveredAt));
  const contexts = new Map<PendingKnowledgeObservation, string>();
  let unpaired = ordered.length;
  let answered = 0;
  for (const { at, text } of [...(transcript?.promptContexts ?? [])].reverse()) {
    const index = ordered.findLastIndex(
      (entry, position) =>
        position < unpaired && entry.transcriptOffset <= at && carriesEnding(entry, text),
    );
    if (index === -1) continue;
    contexts.set(ordered[index]!, text);
    unpaired = index;
    // Contexts of queued prompts are written one by one; the model's reply follows the last.
    if ((transcript?.repliedAt ?? -1) > at) answered = Math.max(answered, index + 1);
  }
  return { contexts, answered: new Set(ordered.slice(0, answered)) };
}
