// ADR-0970: the rules for the files the session's last turn that wrote did, the running one
// included (ADR-1054), at the session start that emptied its context. The session goes on writing
// after a compaction, so these rules go out with the start's part
// handlers, before its next tool call. They are the ones that call would bring, chosen the same
// way. Each part handler reads them itself and changes no state: a rule counts as delivered only by
// the evidence its part leaves, and one no part printed stays due with the next call.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleDeliveredToken,
  knowledgeRuleRepositoryWide,
  selectKnowledgeDelivery,
  sha256,
  writtenFilesLine,
  type KnowledgeRuleProfile,
  type RepositoryRuleSetRule,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import {
  emptiedKnowledgeSession,
  readTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { readShellWrites, type ShellWrites } from "./terminal-shell-writes.js";

export interface WrittenRulesAtStart {
  /** Which files the rules cover, as the answer says it. */
  cover: string;
  /** Whole rules, most relevant first. */
  rules: RepositoryRuleSetRule[];
}

/** Every rule a tool call would bring for the written files, had the context received none. */
function rulesForWritten(
  rules: readonly KnowledgeRuleProfile[],
  written: NonNullable<ShellWrites["written"]>,
): RepositoryRuleSetRule[] {
  const { loadedRuleIds } = selectKnowledgeDelivery({
    header: "",
    rules: rules.filter((rule) => !knowledgeRuleRepositoryWide(rule)),
    trigger: written,
    actor: { role: null, phase: null },
    session: { delivered: {}, deniedScopes: [] },
    characterLimit: Number.POSITIVE_INFINITY,
  });
  const byId = new Map(rules.map((rule) => [rule.ruleId, rule]));
  return loadedRuleIds.map((ruleId) => {
    const rule = byId.get(ruleId)!;
    return {
      ruleId,
      contentHash: knowledgeRuleDeliveredToken(rule),
      block: knowledgeRuleBlock(rule),
    };
  });
}

/**
 * The rules for what the session's last turn that wrote did before this start emptied its context,
 * or null when none wrote. The start's own handler empties the stored state beside this one, and both
 * forms of it say what was written, so their order does not matter.
 */
export async function writtenRulesAtStart(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
}): Promise<WrittenRulesAtStart | null> {
  const session = emptiedKnowledgeSession(
    await readTerminalKnowledgeSession(input.evidenceRoot, input.provider, input.providerSessionId),
    input.now,
  );
  if (session.writtenRulesDue !== true) return null;
  const storage = await openReadOnlyKnowledgeStoreStorage(input.evidenceRoot);
  try {
    const { rules } = await readDeliverableKnowledgeRules(
      storage,
      input.executionRoot,
      sha256(input.providerSessionId),
    );
    const { written } = await readShellWrites({
      executionRoot: input.executionRoot,
      calls: [],
      triggers: [],
      session,
      rules: { rules },
      now: input.now,
    });
    if (written === null) return null;
    const covering = rulesForWritten(rules, written);
    return covering.length === 0 ? null : { cover: writtenFilesLine(written), rules: covering };
  } finally {
    await storage.close();
  }
}
