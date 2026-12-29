// What follows a prompt's delivered context: the marks that keep a later prompt from showing the
// same again. Each fails apart, after the answer went out.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { writeLearnedNoticeCursor } from "./learned-notice-state.js";
import { markUnlinkedTold } from "./terminal-freshness-turn-end.js";
import { promptOldMessagesShown } from "./terminal-old-messages.js";
import type { PreparedTerminalPromptContext } from "./terminal-prompt-context.js";
import { recordPromptRuleForms } from "./terminal-prompt-rule-forms.js";
import { markTurnGovernanceShown } from "./turn-governance.js";

/** A mark that could not be written: the provider has its answer, so only the hook's log can say it. */
const promptMarkNotRecorded = (shown: string, error: unknown): string =>
  `prompt_mark_not_recorded: Lervo could not record that this prompt carried ${shown}, so a later prompt may carry it again: ${error instanceof Error ? error.message : String(error)}\n`;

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
  const sayUnmarked = (shown: string) => (error: unknown) =>
    stderr(promptMarkNotRecorded(shown, error));
  const governance = context.governance;
  if (governance !== undefined && context.additionalContext.includes(governance.line))
    await markTurnGovernanceShown(root, governance.session, governance.pendingAt, occurredAt).catch(
      sayUnmarked("the last turn's judgment"),
    );
  const unlinked = context.unlinkedDocuments;
  if (unlinked !== undefined && context.additionalContext.includes(unlinked.line))
    // Unmarked, the line comes again with the next prompt, which marks it.
    await markUnlinkedTold(root, unlinked, occurredAt).catch(
      sayUnmarked("the last turn's unlinked documents"),
    );
  await promptOldMessagesShown(context.oldMessages, occurredAt, environment).catch(
    sayUnmarked("older messages"),
  );
  const learned = context.learnedNotice;
  if (learned !== undefined && context.additionalContext.includes(learned.line))
    await writeLearnedNoticeCursor(root, learned, occurredAt).catch(
      sayUnmarked("what Lervo learned"),
    );
  await recordPromptRuleForms({
    evidenceRoot: root,
    provider,
    providerSessionId,
    agentId: context.sessionAgentId ?? null,
    ending: context.everyReply ?? null,
    occurredAt,
    transcript,
  }).catch(sayUnmarked("the rules for every reply"));
}
