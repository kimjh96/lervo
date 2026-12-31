import type { AgentModelChoice, AgentSummary, HireableRole } from "@lervo/session-host-contract";
import { create } from "zustand";

import { useWorkspaceStore } from "../../workspaces/model";
import type { Teams } from "../../../ports";
import { managesAgents } from "./decisions";
import type { AgentSheet } from "./sheets";

/** The selected project's agents and the roles it can hire (Lervo ADE agents, "The sidebar"). */
export interface AgentState {
  /** The project the shown list belongs to; null before the first list is asked for. */
  readonly projectId: string | null;
  /** Counts the lists asked for; only the latest ask's answer shows. */
  readonly asks: number;
  /**
   * The project the latest list asked for, which shows once it answers; null before the first.
   * A list asked again follows it, never `projectId`, which still names the project shown before.
   */
  readonly asked: string | null;
  readonly agents: readonly AgentSummary[];
  readonly roles: readonly HireableRole[];
  /** Whether the shown project's list arrived. */
  readonly loaded: boolean;
  /** Whether the shown list is the one kept from the last launch, until the core's arrives. */
  readonly cached: boolean;
  /** The failure code of the last list or hire, or null. */
  readonly failure: string | null;
  /** The latest list each project answered with, by project, which shows as it is asked again. */
  readonly answered: Teams;
  /** The teams kept from the last launch, by project. */
  readonly kept: Teams;
  /** Agents that arrived in the latest list of the same project, such as one just hired. */
  readonly arrived: ReadonlySet<string>;
  /** The models a team agent can run on, most capable first (ADR-0647). */
  readonly models: readonly AgentModelChoice[];
  /** The agent whose profile the main area shows, or null. */
  readonly profile: string | null;
  /** The sheet shown over Lervo, hiring or a project role's words, or null (ADR-0662). */
  readonly sheet: AgentSheet | null;
}

export const useAgentStore = create<AgentState>(() => ({
  projectId: null,
  asks: 0,
  asked: null,
  agents: [],
  roles: [],
  loaded: false,
  cached: false,
  failure: null,
  answered: {},
  kept: {},
  arrived: new Set(),
  models: [],
  profile: null,
  sheet: null,
}));

/**
 * Whether the core answered for the shown project: its list arrived, or its last try failed and
 * the failure shows. A list kept from the last launch is not an answer.
 */
export const listSettled = (state: AgentState): boolean =>
  state.projectId !== null && (state.loaded || state.failure !== null);

/**
 * Whether the sidebar shows a team for the current project `projectId`: the settled list, or the
 * one kept from the last launch. A core that answers no agent command shows none. Until the core
 * has said what it can do, only that project's own kept team shows.
 */
export function teamShown(
  state: AgentState,
  advertised: readonly string[] | null,
  projectId: string | null,
): boolean {
  if (projectId === null) return false;
  if (advertised === null) return state.cached && state.projectId === projectId;
  return managesAgents(advertised) && (state.cached || listSettled(state));
}

/** Shows an agent's profile in the main area, in place of a conversation or the start screen. */
export function openProfile(agentId: string): void {
  useWorkspaceStore.getState().select(null);
  useAgentStore.setState({ profile: agentId });
}

/**
 * Closes the profile when the person turns elsewhere: to a conversation, to new work, or to
 * another project's agents. Returns the unsubscribe function.
 */
export function bindProfile(): () => void {
  const workspaces = useWorkspaceStore.subscribe((state, previous) => {
    if (
      (state.selected !== null && state.selected !== previous.selected) ||
      state.newWorkRequests !== previous.newWorkRequests
    )
      closeProfile();
  });
  const agents = useAgentStore.subscribe((state, previous) => {
    if (state.projectId !== previous.projectId) closeProfile();
  });
  return () => {
    workspaces();
    agents();
  };
}

/** Closes the profile, as choosing a conversation, new work, or another project does. */
export function closeProfile(): void {
  if (useAgentStore.getState().profile !== null) useAgentStore.setState({ profile: null });
}
