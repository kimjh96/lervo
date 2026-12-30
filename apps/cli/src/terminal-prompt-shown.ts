// What follows a prompt's delivered context: the marks that keep a later prompt from showing the
// same again. Each fails apart, after the answer went out.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { writeLearnedNoticeCursor } from "./learned-notice-state.js";
import { codedFailureMessage } from "./terminal-coded-message.js";
import { markUnlinkedTold } from "./terminal-freshness-turn-delta.js";
import { promptOldMessagesShown } from "./terminal-old-messages.js";
import type { PreparedTerminalPromptContext } from "./terminal-prompt-context.js";
import { recordPromptRuleForms } from "./terminal-prompt-rule-forms.js";
import { markTurnGovernanceShown } from "./turn-governance.js";

/** What a prompt may have shown, by the name its unwritten mark is told with. */
const shownParts = {
  turn_judgment: "the last turn's judgment",
  unlinked_documents: "the last turn's unlinked documents",
  older_messages: "older messages",
  learned: "what Lervo learned",
  every_reply_rules: "the rules for every reply",
  rules_and_memory: "rules and memory",
};

/**
 * A mark that could not be written: the provider has its answer, so only the hook's error output
 * can say it, and after a served answer the host's log, which keeps the names and not the words.
 */
function promptMarkNotRecorded(part: keyof typeof shownParts, error: unknown): string {
  return codedFailureMessage(
    "prompt_mark_not_recorded",
    [part],
    `Lervo could not record that this prompt carried ${shownParts[part]}, so a later prompt may carry it again`,
    error,
  );
}

/**
 * Marks the rules and memory of an answer that is going out now. An answer past its deadline, or
 * one whose hook no longer waits for it, reaches nobody, so its rules and memory come again.
 */
export async function markPromptDelivered(
  context: PreparedTerminalPromptContext,
  answer: { deadlineMs: number; awaited: () => boolean; stderr: (message: string) => void },
): Promise<void> {
  if (performance.now() >= answer.deadlineMs || !answer.awaited()) return;
  await context
    .markDelivered?.()
    .catch((error: unknown) => answer.stderr(promptMarkNotRecorded("rules_and_memory", error)));
}

/** Marks what the delivered context showed, so a later prompt does not show it again. */
export async function recordPromptContextShown(
  context: PreparedTerminalPromptContext,
  {
    root,
    provider,
    providerSessionId,
    occurredAt,
    environment,
    stderr,
    served,
    transcript,
  }: {
    root: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    occurredAt: string;
    environment: NodeJS.ProcessEnv;
    stderr: (message: string) => void;
    /** A served prompt recorded its delivery when it answered (ADR-0636). */
    served: boolean;
    /** The session's transcript and its size before the answer. */
    transcript: { path: string; offset: number } | null;
  },
): Promise<void> {
  // ADR-0548 and ADR-0549: in its own process, only a context that every step prepared
  // successfully is the one the provider receives, so delivery is recorded after them all.
  // A failure loses only these observations.
  if (!served) await context.contextShown?.();
  const sayUnmarked = (part: keyof typeof shownParts) => (error: unknown) =>
    stderr(promptMarkNotRecorded(part, error));
  const governance = context.governance;
  if (governance !== undefined && context.additionalContext.includes(governance.line))
    await markTurnGovernanceShown(root, governance.session, governance.pendingAt, occurredAt).catch(
      sayUnmarked("turn_judgment"),
    );
  const unlinked = context.unlinkedDocuments;
  if (unlinked !== undefined && context.additionalContext.includes(unlinked.line))
    // Unmarked, the line comes again with the next prompt, which marks it.
    await markUnlinkedTold(root, unlinked, occurredAt).catch(sayUnmarked("unlinked_documents"));
  await promptOldMessagesShown(context.oldMessages, occurredAt, environment).catch(
    sayUnmarked("older_messages"),
  );
  const learned = context.learnedNotice;
  if (learned !== undefined && context.additionalContext.includes(learned.line))
    await writeLearnedNoticeCursor(root, learned, occurredAt).catch(sayUnmarked("learned"));
  await recordPromptRuleForms({
    evidenceRoot: root,
    provider,
    providerSessionId,
    agentId: context.sessionAgentId ?? null,
    ending: context.everyReply ?? null,
    occurredAt,
    transcript,
  }).catch(sayUnmarked("every_reply_rules"));
}
