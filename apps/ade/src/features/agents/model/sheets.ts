import { useAgentStore } from "./store";

/** The sheet the agents show over Lervo: hiring, or one project role's words. */
export type AgentSheet =
  | { readonly kind: "hire"; readonly roleId: string | null }
  | { readonly kind: "role"; readonly roleId: string };

/** Opens the hire sheet on a role, or on a new role when `roleId` is null. */
export function openHireSheet(roleId: string | null): void {
  useAgentStore.setState({ sheet: { kind: "hire", roleId } });
}

/** Opens a project role's sheet, where its words change and it can be removed. */
export function openRoleSheet(roleId: string): void {
  useAgentStore.setState({ sheet: { kind: "role", roleId } });
}

/**
 * Closes the open sheet when its window could not load, and names why on the agents' failure line,
 * where the person opened it.
 */
export function sheetUnavailable(code: string): void {
  useAgentStore.setState({ sheet: null, failure: code });
}

/** Names why a menu of the agents could not load on their failure line, under the plus. */
export function agentsMenuUnavailable(code: string): void {
  useAgentStore.setState({ failure: code });
}

export function closeAgentSheet(): void {
  if (useAgentStore.getState().sheet !== null) useAgentStore.setState({ sheet: null });
}
