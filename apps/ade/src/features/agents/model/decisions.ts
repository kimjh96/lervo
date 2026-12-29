import type { AgentSummary, HireableRole, SessionWait } from "@lervo/session-host-contract";

import {
  type LiveSessions,
  sessionsOf,
  waitsOf,
  type WorkState,
  workState,
  type Workspace,
} from "../../workspaces/model";

/** Whether the core link answers the agent commands; an older core shows no agents. */
export const managesAgents = (advertised: readonly string[] | null): boolean =>
  advertised?.includes("agents.list") === true;

/** The project's team: agents the owner or the team hired, in the order they were hired. */
export const teamAgents = (agents: readonly AgentSummary[]): AgentSummary[] =>
  agents.filter((agent) => agent.origin === "team");

/** The role "Hire a Product Owner" hires, when the project can hire it. */
/** The role that leads a project's conversations by default (Lervo ADE agents, "No agents yet"). */
export const PRODUCT_OWNER_ROLE = "product-owner";

export const productOwnerRole = (roles: readonly HireableRole[]): HireableRole | undefined =>
  roles.find((role) => role.roleId === PRODUCT_OWNER_ROLE);

/** A role's description as one line: its first sentence. */
export function firstSentence(description: string): string {
  const end = description.search(/[.!?](\s|$)/u);
  return end === -1 ? description : description.slice(0, end + 1);
}

/**
 * The participants a new conversation starts with when the person chose none: the team's product
 * owner, or else a Product Owner that Lervo hires (ADR-0646; Lervo ADE agents, "Participants and
 * sessions").
 */
export function defaultParticipants(team: readonly AgentSummary[]): string[] {
  const owner = team.find((agent) => agent.roleId === PRODUCT_OWNER_ROLE);
  return [owner === undefined ? HIRE_PRODUCT_OWNER : owner.agentId];
}

/**
 * The participants a new conversation in `team`'s project starts with: those the person chose that
 * belong to this team, or the default when none do. A choice made in another project, which the
 * draft keeps across a switch, never reaches this project's start.
 */
export function chosenParticipants(
  chosen: readonly string[] | undefined,
  team: readonly AgentSummary[],
): string[] {
  const here = (chosen ?? []).filter(
    (id) =>
      team.some((agent) => agent.agentId === id) ||
      (id === HIRE_PRODUCT_OWNER && proposesProductOwner(team)),
  );
  return here.length > 0 ? here : defaultParticipants(team);
}

/**
 * The participant that stands for a Product Owner Lervo hires when the work starts, in a project
 * whose team has none (ADR-0646). It leads unless the person chooses others instead.
 */
export const HIRE_PRODUCT_OWNER = "hire:product-owner";

/** Whether the team has no Product Owner, so the start card proposes hiring one. */
export const proposesProductOwner = (team: readonly AgentSummary[]): boolean =>
  !team.some((agent) => agent.roleId === PRODUCT_OWNER_ROLE);

/** The chosen participants with one toggled; the last one stays, since a conversation needs one. */
export function toggleParticipant(chosen: readonly string[], agentId: string): string[] {
  if (!chosen.includes(agentId)) return [...chosen, agentId];
  return chosen.length === 1 ? [...chosen] : chosen.filter((id) => id !== agentId);
}

/** Whether the core takes a new conversation's participants. */
export const takesParticipants = (advertised: readonly string[] | null): boolean =>
  advertised?.includes("workspace.participants") === true;

/** Which of an agent's states shows when its sessions differ: the first of these that any has. */
const SHOWN_FIRST: readonly WorkState[] = ["needsYou", "working", "waiting"];

/** What the agent does, from its sessions in every conversation, those it leads and those it joined. */
export function agentState(
  agentId: string,
  workspaces: readonly Workspace[],
  live: LiveSessions,
): WorkState | null {
  const states = new Set(
    workspaces.flatMap((workspace) =>
      sessionsOf(workspace)
        .filter((session) => session.agentId === agentId)
        .map((session) => workState(session, live)),
    ),
  );
  return SHOWN_FIRST.find((state) => states.has(state)) ?? null;
}

/** What the agent waits for first, across its conversations; null when it waits for nothing. */
export function agentWait(agentId: string, workspaces: readonly Workspace[]): SessionWait | null {
  let first: SessionWait | null = null;
  for (const workspace of workspaces)
    for (const session of sessionsOf(workspace))
      if (session.agentId === agentId)
        for (const wait of waitsOf(session))
          if (first === null || Date.parse(wait.until) < Date.parse(first.until)) first = wait;
  return first;
}

/**
 * The agents working in `workspace`, in the order its sessions list them: the lead first, then
 * each member. A conversation's row shows their marks with the working ring (ADE motion, "Working
 * status"), so who works shows apart from the title.
 */
export function workingAgents(workspace: Workspace, live: LiveSessions): string[] {
  const working = sessionsOf(workspace)
    .filter((session) => workState(session, live) === "working")
    .map((session) => session.agentId)
    .filter((agentId): agentId is string => agentId !== undefined);
  return [...new Set(working)];
}

/**
 * The agents a conversation's row shows working: its own, then those of the sub-conversations a
 * fold hides, each once. A folded parent keeps showing the work under it, so folding never makes a
 * working conversation look idle (owner, 2026-11-29 and 2026-12-02).
 */
export function rowWorkingAgents(
  workspace: Workspace,
  folded: readonly Workspace[],
  live: LiveSessions,
): string[] {
  return [...new Set([workspace, ...folded].flatMap((shown) => workingAgents(shown, live)))];
}

/** The most places a row's group of marks takes; past it, the last place shows a count. */
const MARK_PLACES = 3;

/** What a row's group of marks shows, and whom its ring names. */
interface RowMarks<Agent> {
  /** The agents whose places the group holds: at most `MARK_PLACES`. */
  readonly placed: readonly Agent[];
  /**
   * The count the last place shows over its agent's mark, such as 2 for "+2": every agent past the
   * marks the group shows, the last place's own included. It is 0 while every agent fits.
   */
  readonly count: number;
  /** Every agent in the group, as its ring names them. */
  readonly named: readonly Agent[];
}

/**
 * The group of marks at a conversation row's end, from the agents working there, each that the
 * shown project knows (mockup ade-dot-and-overflow, option C, 2026-12-07). Up to `MARK_PLACES`
 * agents show as marks. Past that, the first two show and the last place shows "+N" for the rest,
 * so the group never grows wider than three places and the title keeps its room. The last place
 * keeps its agent, under the count, so the count comes and goes in that place instead of one place
 * closing as another opens.
 */
export function rowMarks<Agent extends { readonly agentId: string }>(
  working: readonly string[],
  agents: readonly Agent[],
): RowMarks<Agent> {
  const named = working.flatMap((agentId) => agents.filter((agent) => agent.agentId === agentId));
  const placed = named.slice(0, MARK_PLACES);
  const count = named.length > MARK_PLACES ? named.length - (MARK_PLACES - 1) : 0;
  return { placed, count, named };
}
