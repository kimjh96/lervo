// The narrower rules a session start that emptied the context gives back: those for the files the
// session's last turn that wrote did, the running one included (ADR-0970, ADR-1054), and those for
// the kinds of action the session's calls named (ADR-1078). The session goes on after a compaction,
// so these rules go out with the start's part handlers, before its next tool call. They are the ones
// a call would bring, chosen the same way. Each part handler reads them itself and changes no state:
// a rule counts as delivered only by the evidence its part leaves. One no part printed comes with
// the next call when it covers a written file, and holds the next such action when it covers one.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleDeliveredToken,
  knowledgeRuleRepositoryWide,
  selectKnowledgeDelivery,
  sha256,
  takenActionsLine,
  writtenFilesLine,
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleProfile,
  type RepositoryRuleSetRule,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import {
  emptiedKnowledgeSession,
  readTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { readShellWrites } from "./terminal-shell-writes.js";

export interface DueRulesAtStart {
  /** What the rules cover, as the answer says it. */
  cover: string;
  /** Whole rules, most relevant first. */
  rules: RepositoryRuleSetRule[];
}

/** Every rule a tool call would bring for `trigger`, had the context received only `given`. */
function rulesDueFor(
  rules: readonly KnowledgeRuleProfile[],
  trigger: KnowledgeDeliveryTrigger,
  given: readonly RepositoryRuleSetRule[],
): RepositoryRuleSetRule[] {
  const { loadedRuleIds } = selectKnowledgeDelivery({
    header: "",
    rules: rules.filter((rule) => !knowledgeRuleRepositoryWide(rule)),
    trigger,
    actor: { role: null, phase: null },
    session: {
      delivered: Object.fromEntries(given.map((rule) => [rule.ruleId, rule.contentHash])),
      deniedScopes: [],
    },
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
 * The rules for what the session's last turn that wrote did, then those for the actions its calls
 * named, each rule once; none when it did neither. The start's own handler empties the stored state
 * beside this one, and both forms of it say what the session did, so their order does not matter.
 */
export async function dueRulesAtStart(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
}): Promise<DueRulesAtStart[]> {
  const session = emptiedKnowledgeSession(
    await readTerminalKnowledgeSession(input.evidenceRoot, input.provider, input.providerSessionId),
    input.now,
  );
  const actions = session.actionsTaken ?? [];
  if (session.writtenRulesDue !== true && actions.length === 0) return [];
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
      occasion: input.providerSessionId,
    });
    const forFiles = written === null ? [] : rulesDueFor(rules, written, []);
    const forActions = actions.reduce<RepositoryRuleSetRule[]>(
      (due, action) => [
        ...due,
        ...rulesDueFor(rules, { kind: "action", action }, [...forFiles, ...due]),
      ],
      [],
    );
    return [
      ...(written === null ? [] : [{ cover: writtenFilesLine(written), rules: forFiles }]),
      { cover: takenActionsLine(actions), rules: forActions },
    ].filter((due) => due.rules.length > 0);
  } finally {
    await storage.close();
  }
}
