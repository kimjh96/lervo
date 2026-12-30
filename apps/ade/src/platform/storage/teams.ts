import type { AgentSummary, HireableRole } from "@lervo/session-host-contract";

import type { TeamCache, Teams } from "../../ports/teams";
import { hasTexts, isRecord, keptCopy } from "./kept-copy";

const KEY = "lervo.teams";

const isAgent = (value: unknown): value is AgentSummary =>
  hasTexts(value, ["agentId", "displayName", "roleId", "roleName", "status", "origin"]);

const isRole = (value: unknown): value is HireableRole => hasTexts(value, ["roleId", "name"]);

const isTeam = (entry: [string, unknown]): entry is [string, Teams[string]] => {
  const team = entry[1];
  return (
    isRecord(team) &&
    Array.isArray(team.agents) &&
    team.agents.every(isAgent) &&
    Array.isArray(team.roles) &&
    team.roles.every(isRole)
  );
};

/**
 * The teams in the webview's local storage, beside the lists. They hold agents' names, roles, and
 * marks, which this host's core already lists, and nothing a session said. A team that cannot be
 * read is left out, and the others stay.
 */
export function localTeams(storage: Storage = localStorage): TeamCache {
  const copy = keptCopy<{ teams: Teams }>(storage, KEY, ({ teams }) =>
    isRecord(teams) ? { teams: Object.fromEntries(Object.entries(teams).filter(isTeam)) } : null,
  );
  return { load: () => copy.load()?.teams ?? {}, save: (teams) => copy.save({ teams }) };
}
