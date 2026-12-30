import type { AgentSummary, HireableRole } from "@lervo/session-host-contract";

import type { TeamCache, Teams } from "../../ports/teams";

const KEY = "lervo.teams";
/** The stored format; another version is ignored and replaced at the next save. */
const FORMAT = 1;
/** The most a stored copy may take, in UTF-16 code units; larger teams are not kept. */
const MAX_LENGTH = 512 * 1024;

type Team = Teams[string];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasTexts = (value: unknown, fields: readonly string[]): value is Record<string, unknown> =>
  isRecord(value) &&
  fields.every((field) => typeof value[field] === "string" && value[field].length > 0);

const isMark = (value: unknown): boolean =>
  value === undefined || value === null || hasTexts(value, ["sha256"]);

const isAgent = (value: unknown): value is AgentSummary =>
  hasTexts(value, ["agentId", "displayName", "roleId", "roleName", "status", "origin"]) &&
  typeof value.revision === "number" &&
  isMark(value.mark);

const isRole = (value: unknown): value is HireableRole =>
  hasTexts(value, ["roleId", "name", "source"]) && typeof value.description === "string";

const isTeam = (value: unknown): value is Team =>
  hasTexts(value, ["projectId"]) &&
  Array.isArray(value.agents) &&
  value.agents.every(isAgent) &&
  Array.isArray(value.roles) &&
  value.roles.every(isRole) &&
  (value.models === undefined || Array.isArray(value.models));

function parse(stored: string | null): Teams {
  if (stored === null) return {};
  try {
    const value: unknown = JSON.parse(stored);
    if (!isRecord(value) || value.format !== FORMAT || !isRecord(value.teams)) return {};
    const entries = Object.entries(value.teams);
    return Object.fromEntries(entries.filter((entry): entry is [string, Team] => isTeam(entry[1])));
  } catch {
    return {};
  }
}

/**
 * The teams in the webview's local storage, beside the lists. They hold agents' names, roles, and
 * marks, which this host's core already lists, and nothing a session said. The team is listed again
 * at each turn's end, so a copy equal to the stored one is not written again. One copy of at most
 * 512 Ki code units is kept; a larger one is dropped rather than cut.
 */
export function localTeams(storage: Storage = localStorage): TeamCache {
  return {
    load: () => parse(storage.getItem(KEY)),
    save(teams) {
      const serialized = JSON.stringify({ format: FORMAT, teams });
      try {
        if (serialized.length > MAX_LENGTH) storage.removeItem(KEY);
        else if (serialized !== storage.getItem(KEY)) storage.setItem(KEY, serialized);
      } catch {
        // A full or refused storage keeps the previous copy; the core still answers each launch.
      }
    },
  };
}
