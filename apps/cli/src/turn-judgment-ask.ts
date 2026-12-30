// ADR-0738, "Who answers": a turn judgment's calls run through the host's no-capability provider
// adapter, the one scope derivation uses, on the provider's fast tier. They are the turn's own
// work, made within its `Stop`'s time left, so no background admission applies. Every call ends
// at the deadline: an aborted call answers `timeout`, and nothing of it outlives the hook.
import {
  createNoCapabilityProviderJsonRunner,
  type NoCapabilityProviderJsonRunner,
} from "@lervo/repository-knowledge-compiler";
import {
  noCapabilityJsonInvocationStrategy,
  type OwnerRuleTurnAsk,
  type OwnerRuleTurnCallAnswer,
} from "@lervo/repository-knowledge-runtime";

/** The judging provider and model, recorded with each judgment. */
export interface TurnJudgmentJudge {
  provider: "codex" | "claude";
  model: string | null;
}

/** An ask whose calls end at one deadline, and the judge it calls. */
export interface BoundTurnJudgmentAsk {
  judge: TurnJudgmentJudge;
  /** The model of a call that asks for the strong tier, where it is not the judge's; null for the
   * provider's default. */
  strongModel?: string | null;
  ask: OwnerRuleTurnAsk;
}

/**
 * The provider's tier that judges: `fast` for what a hook waits for, `balanced` for files, and
 * `strong` for what a command asks and no hook waits for (ADR-1060).
 */
export type TurnJudgmentTier = "fast" | "balanced" | "strong";

/** Binds the provider's calls to `deadline`, on the `performance.now()` clock; `fast` by default. */
export type OpenTurnJudgmentAsk = (
  provider: "codex" | "claude",
  deadline: number,
  tier?: TurnJudgmentTier,
) => Promise<BoundTurnJudgmentAsk>;

/**
 * Each runner is opened once per system prompt, whose calls all ask for one tier, and every call
 * on it starts a fresh provider session. Only named exports are imported, so the hook runtime
 * bundle carries the runner and the strategy, never the resident.
 */
export const openTurnJudgmentAsk: OpenTurnJudgmentAsk = async (
  provider,
  deadline,
  tier = "fast",
) => {
  const strategy = noCapabilityJsonInvocationStrategy(provider);
  const models = {
    fast: strategy.fastModel,
    balanced: strategy.balancedModel,
    strong: strategy.strongModel,
  };
  const model = models[tier] ?? null;
  const strongModel = models.strong ?? model;
  const remaining = () => deadline - performance.now();
  // ADR-0799: the calls run after the served hook restored the server's own values, while the
  // server may apply another session's, so each spawns with the environment of the hook that asked.
  const environment = { ...process.env };
  const runners = new Map<string, Promise<NoCapabilityProviderJsonRunner>>();
  const runner = (
    systemPrompt: string,
    asked: string | null,
  ): Promise<NoCapabilityProviderJsonRunner> => {
    let opened = runners.get(systemPrompt);
    if (opened === undefined) {
      opened = createNoCapabilityProviderJsonRunner({
        strategy,
        ...(asked === null ? {} : { model: asked }),
        systemPrompt,
        environment,
        timeoutMs: Math.min(600_000, Math.max(1_000, Math.ceil(remaining()))),
      });
      runners.set(systemPrompt, opened);
    }
    return opened;
  };
  const ask: OwnerRuleTurnAsk = async ({ systemPrompt, request, tier: named }) => {
    const left = remaining();
    if (left <= 0)
      return {
        status: "failed",
        reason: "timeout",
        notCalled: true,
      } satisfies OwnerRuleTurnCallAnswer;
    const signal = AbortSignal.timeout(Math.ceil(left));
    try {
      const opened = await runner(systemPrompt, named === "strong" ? strongModel : model);
      // A runner that cannot report usage leaves it null, which reads as unknown.
      const { value, usage } =
        opened.resolveObserved === undefined
          ? { value: await opened.resolve(request, signal), usage: null }
          : await opened.resolveObserved(request, signal);
      return { status: "answered", value, usage };
    } catch {
      return { status: "failed", reason: signal.aborted ? "timeout" : "call_failed" };
    }
  };
  return { judge: { provider, model }, strongModel, ask };
};
