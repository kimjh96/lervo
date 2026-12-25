import { createNoCapabilityProviderJsonRunner } from "@lervo/repository-knowledge-compiler";
import {
  noCapabilityJsonInvocationStrategy,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";

import {
  modelCallOptions,
  readHostSelection,
  type ReadModelSelection,
} from "./model-role-routes.js";

/** The bound the evaluation replay gives each derivation call. */
const SCOPE_CALL_TIMEOUT_MS = 180_000;

/**
 * The foreground provider call of a rule scope derivation (ADR-0732):
 * intake and `lervo knowledge rules derive` make it themselves instead of waiting for
 * the resident's admitted call. Each call runs in a fresh no-capability session, so the check
 * never sees the proposal's session. It uses the `background` route the resident's derivation
 * uses (ADR-0612), so a decision is the same derivation wherever it runs. A call that fails
 * answers `failed`, and the caller decides nothing from it.
 */
export function askKnowledgeRuleScope(
  provider: "codex" | "claude",
  readSelection: ReadModelSelection = readHostSelection,
): KnowledgeRuleScopeAsk {
  return async ({ systemPrompt, request }) => {
    try {
      const runner = await createNoCapabilityProviderJsonRunner({
        strategy: noCapabilityJsonInvocationStrategy(provider),
        ...modelCallOptions(await readSelection(), "background", provider),
        systemPrompt,
        timeoutMs: SCOPE_CALL_TIMEOUT_MS,
      });
      if (runner.resolveObserved === undefined)
        return { status: "answered", value: await runner.resolve(request) };
      const { value, source } = await runner.resolveObserved(request);
      return { status: "answered", value, ...(source === undefined ? {} : { source }) };
    } catch {
      return { status: "failed" };
    }
  };
}

export type AskKnowledgeRuleScope = typeof askKnowledgeRuleScope;
