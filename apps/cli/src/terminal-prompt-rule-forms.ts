// Records the rules for every reply a prompt's context ended with, each in the form the model got
// (ADR-0853), once the prompt's answer is given. Losing the record loses only what is known of the
// prompt, so its forms read as unknown; it never fails or changes the prompt. Where every prompt
// empties the context as far as Lervo can tell, a prompt that ended with no such rule is recorded
// too, so the emptying is known. The rules are left for the observer first, as every other delivery
// is (ADR-0931), when the provider's transcript can show them.
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  readKnowledgeStore,
  recordKnowledgeDelivery,
  ruleDeliveryFormWritable,
} from "@lervo/repository-knowledge-runtime";

import type { LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";
import { leaveForObservation } from "./terminal-knowledge-observation-wait.js";
import { contextResets, knowledgeObservable } from "./terminal-knowledge-reading.js";
import { readTerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { openHookKnowledgeStore } from "./terminal-kept-knowledge-stores.js";

export async function recordPromptRuleForms(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  /** The rules for every reply that end the prompt's context, or null when it has none. */
  ending: LoadedEveryReplyEnding | null;
  occurredAt: string;
  /** The session's transcript and its size before the answer; null when the hook does not know it. */
  transcript: { path: string; offset: number } | null;
}): Promise<void> {
  const { ending } = input;
  const empties = contextResets(input.provider, "prompt");
  if (ending === null && !empties) return;
  const contextStartedAt = empties
    ? input.occurredAt
    : (
        await readTerminalKnowledgeSession(
          input.evidenceRoot,
          input.provider,
          input.providerSessionId,
        )
      ).contextStartedAt;
  const storage = await openHookKnowledgeStore(input.evidenceRoot);
  try {
    if (!knowledgeStoreWritable(storage) || !ruleDeliveryFormWritable(storage)) return;
    const turnDigest = sha256(`${input.providerSessionId}\0prompt:${input.occurredAt}`);
    const now = new Date(input.occurredAt);
    if (ending !== null && input.transcript !== null && knowledgeObservable(input.provider))
      await leaveForObservation(
        input.evidenceRoot,
        {
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          transcriptPath: input.transcript.path,
        },
        {
          turnDigest,
          version: ending.version,
          deliveredAt: input.occurredAt,
          transcriptOffset: input.transcript.offset,
          rules: [],
          endingRules: ending.fullRules,
        },
        now,
      );
    recordKnowledgeDelivery(
      storage,
      {
        sessionDigest: sha256(input.providerSessionId),
        agentId: input.agentId,
        adapter: input.provider,
        trigger: "prompt",
        turnDigest,
        version: ending?.version ?? readKnowledgeStore(storage).version,
        selectedRuleIds: [],
        loadedRuleIds: [],
        omittedRules: [],
        ruleForms: ending?.ruleForms ?? [],
        ...(contextStartedAt === undefined ? {} : { contextStartedAt }),
        subagentDigest: null,
        decision: "context",
        outputCharacters: ending?.text.length ?? 0,
      },
      now,
    );
  } finally {
    await storage.close();
  }
}
