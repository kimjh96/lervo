// The names a row's text shows as mentions only since after it was painted (Lervo ADE rooms, "The
// ADE").
import type { AgentSummary } from "@lervo/session-host-contract";
import { createContext, useContext, useLayoutEffect, useMemo } from "react";

import { teamAgents, useAgentStore } from "../../agents";

/** Whether a mention of the agent named so was recognised after its text was painted. */
export type IsLate = (agentId: string, name: string) => boolean;

/**
 * The team each row was first painted with, for as long as the conversation stays open. The pill's
 * padding and weight pushed the words after a name 4 to 8.5 px sideways when the list of agents came
 * after the words did, so a name found that way is a pill that takes no room until the conversation
 * is opened again (Mira, pli_0ab17031). A row that the list takes away and mounts again keeps it.
 */
export class PaintedTeams {
  private readonly teams = new Map<string, readonly AgentSummary[]>();

  painted(row: string, team: readonly AgentSummary[]): void {
    if (!this.teams.has(row)) this.teams.set(row, team);
  }

  isLate(row: string, agentId: string, name: string): boolean {
    const team = this.teams.get(row);
    if (team === undefined) return false;
    const said = name.toLowerCase();
    return !teamAgents(team).some(
      (agent) => agent.agentId === agentId && `@${agent.displayName}`.toLowerCase() === said,
    );
  }
}

const Teams = createContext<PaintedTeams | null>(null);
const Late = createContext<IsLate>(() => false);

/** Gives the rows of one open conversation the teams they were painted with. */
export const PaintedTeamsProvider = Teams.Provider;
/** Gives the text of one row what `useLateMentions` answered for it. */
export const LateMentionsProvider = Late.Provider;

/** Which mentions of the row named `row` come late. The team it is painted with counts as known. */
export function useLateMentions(row: string): IsLate {
  const teams = useContext(Teams);
  // Before the paint: a list that comes between the two would otherwise move the words.
  useLayoutEffect(() => teams?.painted(row, useAgentStore.getState().agents), [teams, row]);
  return useMemo(() => (agentId, name) => teams?.isLate(row, agentId, name) ?? false, [teams, row]);
}

/** Which mentions of the row the text stands in come late; none outside a conversation's rows. */
export const useIsLate = (): IsLate => useContext(Late);
