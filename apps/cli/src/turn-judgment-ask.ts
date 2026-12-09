// ADR-0738, "Who answers": a turn judgment's calls run through the host's no-capability provider
// adapter, the one scope derivation uses, on the provider's fast tier. They are the turn's own
// work, made within its `Stop`'s time left, so no background admission applies. Every call ends
// at the deadline: an aborted call answers `timeout`, and nothing of it outlives the hook.
// ADR-0817: they take the `background` route's model and effort, as scope derivation and the
// resident's judgment of the same turn do, so the owner's choice reaches the `Stop`'s calls too.
import { createNoCapabilityProviderJsonRunner } from "@lervo/repository-knowledge-compiler";
import {
  noCapabilityJsonInvocationStrategy,
  type OwnerRuleTurnAsk,
  type OwnerRuleTurnCallAnswer,
} from "@lervo/repository-knowledge-runtime";

import { modelCallOptions, readHostSelection } from "./model-role-routes.js";

/** The judging provider and model, recorded with each judgment. */
export interface TurnJudgmentJudge {
  provider: "codex" | "claude";
  model: string | null;
}

/** An ask whose calls end at one deadline, and the judge it calls. */
export interface BoundTurnJudgmentAsk {
  judge: TurnJudgmentJudge;
  ask: OwnerRuleTurnAsk;
}

/** Binds the provider's calls to `deadline`, on the `performance.now()` clock. */
export type OpenTurnJudgmentAsk = (
  provider: "codex" | "claude",
  deadline: number,
) => Promise<BoundTurnJudgmentAsk>;

type Runner = { resolve(input: unknown, signal?: AbortSignal): Promise<unknown> };

/**
 * Each runner is opened once per system prompt, the judgment's and the check's, and every call
 * on it starts a fresh provider session. Only named exports are imported, so the hook runtime
 * bundle carries the runner and the strategy, never the resident.
 */
export const openTurnJudgmentAsk: OpenTurnJudgmentAsk = async (provider, deadline) => {
  const strategy = noCapabilityJsonInvocationStrategy(provider);
  const route = modelCallOptions(await readHostSelection(), "background", provider);
  // A route without a model keeps the fast tier; a route without an effort, the provider's default.
  const model = route.model ?? strategy.fastModel ?? null;
  const { reasoningEffort } = route;
  const remaining = () => deadline - performance.now();
  // ADR-0799: the calls run after the served hook restored the server's own values, while the
  // server may apply another session's, so each spawns with the environment of the hook that asked.
  const environment = { ...process.env };
  const runners = new Map<string, Promise<Runner>>();
  const runner = (systemPrompt: string): Promise<Runner> => {
    let opened = runners.get(systemPrompt);
    if (opened === undefined) {
      opened = createNoCapabilityProviderJsonRunner({
        strategy,
        ...(model === null ? {} : { model }),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        systemPrompt,
        environment,
        timeoutMs: Math.min(600_000, Math.max(1_000, Math.ceil(remaining()))),
      });
      runners.set(systemPrompt, opened);
    }
    return opened;
  };
  const ask: OwnerRuleTurnAsk = async ({ systemPrompt, request }) => {
    const left = remaining();
    if (left <= 0) return { status: "failed", reason: "timeout" } satisfies OwnerRuleTurnCallAnswer;
    const signal = AbortSignal.timeout(Math.ceil(left));
    try {
      const value = await (await runner(systemPrompt)).resolve(request, signal);
      return { status: "answered", value };
    } catch {
      return { status: "failed", reason: signal.aborted ? "timeout" : "call_failed" };
    }
  };
  return { judge: { provider, model }, ask };
};
