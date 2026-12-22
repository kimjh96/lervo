// Records the rules for every reply a prompt's context ended with, each in the form the model got
// (ADR-0853), once the prompt's answer is given. Losing the record loses only what is known of the
// prompt, so its forms read as unknown; it never fails or changes the prompt.
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  recordKnowledgeDelivery,
  ruleDeliveryFormWritable,
} from "@lervo/repository-knowledge-runtime";

import type { LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";

export async function recordPromptRuleForms(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  ending: LoadedEveryReplyEnding;
  occurredAt: string;
}): Promise<void> {
  const storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  try {
    if (!knowledgeStoreWritable(storage) || !ruleDeliveryFormWritable(storage)) return;
    recordKnowledgeDelivery(
      storage,
      {
        sessionDigest: sha256(input.providerSessionId),
        agentId: input.agentId,
        adapter: input.provider,
        trigger: "prompt",
        turnDigest: sha256(`${input.providerSessionId}\0prompt:${input.occurredAt}`),
        version: input.ending.version,
        selectedRuleIds: [],
        loadedRuleIds: [],
        omittedRules: [],
        ruleForms: input.ending.ruleForms,
        decision: "context",
        outputCharacters: input.ending.text.length,
      },
      new Date(input.occurredAt),
    );
  } finally {
    await storage.close();
  }
}
