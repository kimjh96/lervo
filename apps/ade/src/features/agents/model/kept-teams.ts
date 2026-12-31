// The team of the current project from the launch on (Lervo ADE agents, "Arrival"): the one kept from
// the last launch stands in until the core lists it.
import type { ApplicationCommands, TeamCache, Teams } from "../../../ports";
import { useWorkspaceStore } from "../../workspaces/model";
import { managesAgents, teamAgents } from "./decisions";
import { showKeptTeam, showProjectAgents } from "./listing";
import { useAgentStore } from "./store";

/** Reads the teams kept from the last launch, which show until the core lists them. */
export function restoreTeams(cache: TeamCache): void {
  useAgentStore.setState({ kept: cache.load() });
}

/** What the next launch may show before the core answers: every listed project's latest team. */
function teamsToKeep(): Teams {
  const { kept, answered } = useAgentStore.getState();
  const listed = new Set(
    useWorkspaceStore.getState().repositories.map((repository) => repository.projectId),
  );
  return Object.fromEntries(
    Object.entries({ ...kept, ...answered })
      .filter(([projectId]) => listed.has(projectId))
      .map(([projectId, team]) => [projectId, { ...team, agents: teamAgents(team.agents) }]),
  );
}

/**
 * Lists the current project's agents as the project becomes known, on every load of the lists, and
 * when the person switches projects. It asks from the first lists on, not from the first screen on,
 * so the launch view can wait for the answer. Until the core says what it can do, the kept team
 * shows. Every answer is kept for the next launch. Returns the stop function.
 */
export function bindTeam(input: {
  commands: ApplicationCommands;
  teams: TeamCache;
  /** Tells the commands the core advertised, null before it did, now and with each load. */
  advertised: (changed: (commands: readonly string[] | null) => void) => () => void;
  /** Tells the current project, now and when it may have changed. */
  project: (changed: (projectId: string | null) => void) => () => void;
}): () => void {
  let advertised: readonly string[] | null = null;
  let projectId: string | null = null;
  let asking = false;
  let bound = true;
  // One load of the lists tells both; they ask once, together.
  const ask = () => {
    if (asking) return;
    asking = true;
    queueMicrotask(() => {
      asking = false;
      if (!bound || projectId === null) return;
      if (managesAgents(advertised)) void showProjectAgents(input.commands, projectId);
      else if (advertised === null) showKeptTeam(projectId);
    });
  };
  const unbind = [
    input.advertised((commands) => {
      advertised = commands;
      ask();
    }),
    input.project((current) => {
      if (current === projectId) return;
      projectId = current;
      ask();
    }),
    useAgentStore.subscribe((state, previous) => {
      if (state.answered !== previous.answered) input.teams.save(teamsToKeep());
    }),
  ];
  return () => {
    bound = false;
    for (const each of unbind) each();
  };
}
