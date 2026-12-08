// ADR-0765: the owner's delegate, who acts for the owner on what the owner holds. The records never
// name it, so `lervo work` reads it from the project's agents and tells the core.
import { listAgents, type WorkforceAgent } from "@lervo/agent-workforce";
import type { WorkLedger } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";

/** The role of the agent the owner hires to own the product (ADE projects, the role template). */
const PRODUCT_OWNER_ROLE = "product-owner";

/**
 * Whether the agent is the owner's delegate: an active team agent with the product-owner role that
 * the owner hired, so no agent stands above it. A product owner another agent hired, a suspended or
 * retired one, or one of Lervo's own agents is not.
 */
export function isOwnerDelegate(agents: readonly WorkforceAgent[], agentId: string): boolean {
  return agents.some(
    (agent) =>
      agent.agentId === agentId &&
      agent.status === "active" &&
      agent.roleId === PRODUCT_OWNER_ROLE &&
      agent.parentAgentId === null &&
      agent.origin !== "lervo",
  );
}

/**
 * Reads whether the agent is the owner's delegate. A registry that does not read refuses with its
 * own reason, so a move for the owner is never refused as not the caller's when Lervo could not
 * tell (rule_71ba).
 */
export async function readOwnerDelegate(root: string, agentId: string): Promise<boolean> {
  const agents = await listAgents(root, { readOnly: true }).catch((error: unknown) => {
    throw new CommandFailure(
      "agent_registry_unreadable",
      `Lervo could not read the project's agents, so it cannot tell whether you act for the owner; nothing was changed (${error instanceof Error ? error.message : String(error)}).`,
    );
  });
  return isOwnerDelegate(agents, agentId);
}

/** Whether the caller acts for the owner on one record, read before the move decides. */
export interface OwnerDelegateReading {
  readonly delegate: boolean;
  /** False when the owner came to hold the record since, so the move starts over and reads again. */
  current(latest: WorkLedger): boolean;
}

/**
 * Reads the agents only when the owner holds the record, so a registry that does not read never
 * refuses a move the owner has no part in.
 */
export async function ownerDelegateFor(
  root: string,
  ledger: WorkLedger,
  itemId: string,
  agentId: string,
): Promise<OwnerDelegateReading> {
  const read = ledger.records.get(itemId)?.with.kind === "owner";
  const delegate = read && (await readOwnerDelegate(root, agentId));
  return {
    delegate,
    current: (latest) => read || latest.records.get(itemId)?.with.kind !== "owner",
  };
}

/**
 * Whether `lervo work list` shows what the owner holds. A registry that does not read leaves it out
 * and says so, and the agent's own records are listed still.
 */
export async function delegateToList(
  root: string,
  agentId: string,
  warn: (line: string) => void,
): Promise<boolean> {
  return readOwnerDelegate(root, agentId).catch((error: unknown) => {
    warn(
      `${error instanceof Error ? error.message : String(error)} What the owner holds is not listed.\n`,
    );
    return false;
  });
}
