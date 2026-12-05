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
 * The profile's model menu: each tier of the provider's line-up, and the tiers the agent cannot
 * move to now shown but not chosen, so the menu never sends a change the core refuses.
 */
export function tierChoices(
  model: Pick<AgentModel, "tier" | "effort">,
  models: readonly { tier: string; displayName: string }[],
): { value: string; text: string; disabled: boolean }[] {
  const changeable = tierChangeable(model);
  return models.map((choice) => ({
    value: choice.tier,
    text: choice.displayName,
    disabled: !changeable && choice.tier !== model.tier,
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
  const tier = effort === "auto" ? (model.roleTier ?? model.tier) : model.tier;
  return { tier, effort };
}
