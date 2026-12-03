// The roles a project can hire, with the names the ADE and conversations show.
import {
  effectiveAgentInstructions,
  readAgentDefaults,
  rolePersona,
  type EffectiveAgentInstruction,
  type WorkforceAgent,
} from "@lervo/agent-workforce";
import { listRoleContracts, listRoleTemplates } from "@lervo/roles";

/**
 * The project's roles with their names and one-line descriptions, and a map from role ID to name.
 * A template role, such as the product owner, can be hired before the project has it: hiring
 * writes it (Lervo ADE projects, "The product-owner role template").
 */
export async function roleCatalog(root: string) {
  const roles: { roleId: string; name: string; description: string; source: string }[] = (
    await listRoleContracts(root)
  ).map((role) => ({
    roleId: role.roleId,
    name: role.definition.profile.name,
    description: role.definition.profile.description,
    source: role.sourceKind,
  }));
  for (const template of listRoleTemplates())
    if (!roles.some((role) => role.roleId === template.roleId))
      roles.push({ ...template, source: "repository" });
  return { roles, names: new Map(roles.map((role) => [role.roleId, role.name])) };
}

/**
 * The defaults an agent follows until the owner gives their own (pli_052e709f): its role's persona
 * and the repository's default instructions, for the kinds the owner gave none of.
 */
export async function agentRoleDefaults(
  root: string,
  agent: Pick<WorkforceAgent, "roleId" | "instructions">,
): Promise<EffectiveAgentInstruction[]> {
  const { roles } = await roleCatalog(root).catch(() => ({ roles: [] }));
  return effectiveAgentInstructions(agent.instructions, [
    ...rolePersona(roles.find((role) => role.roleId === agent.roleId) ?? {}),
    ...(await readAgentDefaults(root)),
  ]).filter((item) => item.byDefault);
}
