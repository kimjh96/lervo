// The roles a project can hire, with the names the ADE and conversations show.
import { readRoleRegistry } from "./repository.js";
import { listRoleTemplates } from "./role-templates.js";

/**
 * The project's roles with their names and one-line descriptions, and a map from role ID to name.
 * A template role, such as the product owner, can be hired before the project has it: hiring
 * writes it (Lervo ADE projects, "The product-owner role template"). A role whose file does not
 * resolve is not offered and names no agent; its agents show `role_unresolved` with the role's own
 * failure (ADR-0848), and the rest of the team and its roles still list. `failures` holds why each
 * such role did not resolve, so a caller can tell it from a role the project does not have.
 */
export async function roleCatalog(root: string) {
  const registry = await readRoleRegistry(root);
  const roles: { roleId: string; name: string; description: string; source: string }[] =
    registry.contracts.map((role) => ({
      roleId: role.roleId,
      name: role.definition.profile.name,
      description: role.definition.profile.description,
      source: role.sourceKind,
    }));
  for (const template of listRoleTemplates())
    if (
      !registry.failures.has(template.roleId) &&
      !roles.some((role) => role.roleId === template.roleId)
    )
      roles.push({ ...template, source: "repository" });
  return {
    roles,
    names: new Map(roles.map((role) => [role.roleId, role.name])),
    failures: registry.failures,
  };
}
