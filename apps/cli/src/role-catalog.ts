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
 * The project's roles with their names and one-line descriptions, a map from role ID to name, and
 * a map from role ID to the judgments its holders' work is held to: the requirements of its
 * `separate_semantic` checks (ADR-0808). Lervo runs deterministic and project-verification checks
 * itself; only a judgment is the holder's to make, so only judgments reach its sessions. A template
 * role, such as the product owner, can be hired before the project has it: hiring writes it (Lervo
 * ADE projects, "The product-owner role template").
 */
export async function roleCatalog(root: string) {
  const contracts = await listRoleContracts(root);
  const roles: { roleId: string; name: string; description: string; source: string }[] =
    contracts.map((role) => ({
      roleId: role.roleId,
      name: role.definition.profile.name,
      description: role.definition.profile.description,
      source: role.sourceKind,
    }));
  for (const template of listRoleTemplates())
    if (!roles.some((role) => role.roleId === template.roleId))
      roles.push({ ...template, source: "repository" });
  const judgments = new Map(
    contracts.map((role) => [
      role.roleId,
      role.definition.evaluation.checks
        .filter((check) => check.method === "separate_semantic")
        .map((check) => check.requirement),
    ]),
  );
  return { roles, names: new Map(roles.map((role) => [role.roleId, role.name])), judgments };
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
    ...(await readAgentDefaults(root)),
    ...rolePersona(roles.find((role) => role.roleId === agent.roleId) ?? {}),
  ]).filter((item) => item.byDefault);
}
