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
