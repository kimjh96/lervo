import type { AgentSummary } from "@lervo/session-host-contract";

type AgentModel = NonNullable<AgentSummary["model"]>;

/**
 * Whether the agent's tier can change now. The core keeps Auto effort on the role's own tier until
 * it can store auto with any tier (ADR-0723) and refuses Auto at another tier with `agent_invalid`,
 * so an agent at Auto, as every new hire is, stands on its role's tier until an effort is named.
 */
export function tierChangeable(model: Pick<AgentModel, "effort">): boolean {
  return model.effort !== "auto";
}

/**
 * The tier Auto effort runs on: the role's, as the core lists it, or the agent's own from a core
 * that does not. An agent recorded at Auto on another tier, as before ADR-0723 a role could leave
 * one, still runs Auto only on its role's.
 */
export function autoTier(model: Pick<AgentModel, "tier" | "roleTier">): string {
  return model.roleTier ?? model.tier;
}

/** The provider's name for the model Auto effort runs on, such as "Opus". */
export function autoModelName(
  model: Pick<AgentModel, "tier" | "roleTier" | "displayName">,
  models: readonly { tier: string; displayName: string }[],
): string {
  const tier = autoTier(model);
  const listed = models.find((choice) => choice.tier === tier)?.displayName;
  return listed ?? (tier === model.tier ? model.displayName : undefined) ?? tier;
}

/**
 * The profile's model menu: each tier of the provider's line-up, and the tiers the agent cannot
 * move to now shown but not chosen, so the menu never sends a change the core refuses. At Auto only
 * the tier Auto runs on can be chosen.
 */
export function tierChoices(
  model: Pick<AgentModel, "tier" | "effort" | "roleTier">,
  models: readonly { tier: string; displayName: string }[],
): { value: string; text: string; disabled: boolean }[] {
  const changeable = tierChangeable(model);
  return models.map((choice) => ({
    value: choice.tier,
    text: choice.displayName,
    disabled: !changeable && choice.tier !== autoTier(model),
  }));
}

/**
 * The change an effort chosen in the profile asks for. Auto runs only on the role's tier, so Auto
 * chosen on another model moves the agent to its role's model, which the core lists; the menu then
 * never sends a change the core refuses. A core before it listed the role's tier gets the agent's
 * own tier, and its refusal says what to choose.
 */
export function effortChange(
  model: Pick<AgentModel, "tier" | "roleTier">,
  effort: string,
): { tier: string; effort: string } {
  const tier = effort === "auto" ? autoTier(model) : model.tier;
  return { tier, effort };
}
