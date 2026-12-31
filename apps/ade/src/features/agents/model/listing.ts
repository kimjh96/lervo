import type { ApplicationResults } from "@lervo/session-host-contract";

import { type ApplicationCommands, failureCode, RequestFailure } from "../../../ports";
import { useAgentStore } from "./store";

/**
 * The longest one ask for the agents takes, its tries and the waits between them together. The
 * launch holds the conversations until this ask ends (ADE motion, "Launch"), and the core's own
 * deadline is for commands that do long work, which a list does not.
 */
const LIST_LIMIT_MS = 20_000;

/** How a failed list tries again: the waits before each new try, their limit, and how to wait. */
export interface ListRetry {
  readonly delaysMs: readonly number[];
  readonly limitMs: number;
  readonly wait: (ms: number) => Promise<void>;
}

/**
 * Three more tries over about seven seconds. A list can fail for a moment, as it did in the same
 * second a cloned project was registered (2026-11-28), and the same request answered soon after.
 */
const LIST_RETRY: ListRetry = {
  delaysMs: [1_000, 2_000, 4_000],
  limitMs: LIST_LIMIT_MS,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

type Listed = ApplicationResults["agents.list"];

/**
 * Shows the selected project's agents (Lervo ADE agents, "The sidebar"). A project asked before
 * shows the list it answered with last, at once, until the new one arrives, so a conversation
 * opened there names its speakers without waiting for the core; one only kept from the last launch
 * shows that one the same way. A project with neither leaves the
 * shown list until its own arrives, so switching projects crossfades the rows instead of emptying
 * them (ADE craft rules, 13). A failed list tries again after each of the retry's waits, and its
 * failure shows once the last try failed or the limit passed, which ends the try still running
 * too; asking again, as returning to the project or the next reload does, starts over. Only the
 * latest ask's answer shows.
 */
export async function showProjectAgents(
  commands: ApplicationCommands,
  projectId: string,
  retry: ListRetry = LIST_RETRY,
): Promise<void> {
  const ask = useAgentStore.getState().asks + 1;
  useAgentStore.setState({ asks: ask, asked: projectId });
  const current = () => useAgentStore.getState().asks === ask;
  const { projectId: shown, answered } = useAgentStore.getState();
  const last = answered[projectId];
  if (shown !== projectId) {
    if (last === undefined) showKeptTeam(projectId);
    else showListed(projectId, last);
  }
  const limit = { passed: false };
  const passed = retry.wait(retry.limitMs).then(() => {
    limit.passed = true;
  });
  for (let attempt = 0; ; attempt += 1) {
    try {
      const listed = await Promise.race([
        commands.run("agents.list", { projectId }),
        passed.then(() => Promise.reject(new RequestFailure("request_timeout"))),
      ]);
      if (current()) showListed(projectId, listed);
      return;
    } catch (failure) {
      if (!current()) return;
      leaveOtherProject(projectId);
      const delay = retry.delaysMs[attempt];
      if (!limit.passed && delay !== undefined) await Promise.race([retry.wait(delay), passed]);
      if (!current()) return;
      if (limit.passed || delay === undefined) {
        useAgentStore.setState({ failure: failureCode(failure) });
        return;
      }
    }
  }
}

/**
 * Lists `projectId`'s agents again after a change made there, such as a hire, unless the sidebar
 * asked for another project's list since. A change finished after the person switched projects
 * would otherwise become the latest ask and show its project's team under the next project's
 * conversations, unnamed and without marks (Bora, #938).
 */
export async function refreshProjectAgents(
  commands: ApplicationCommands,
  projectId: string,
): Promise<void> {
  const { asked } = useAgentStore.getState();
  if (asked !== null && asked !== projectId) return;
  await showProjectAgents(commands, projectId);
}

/**
 * Shows the team kept from the last launch for `projectId`, when one is kept and no list of that
 * project shows yet.
 */
export function showKeptTeam(projectId: string): void {
  const { projectId: shown, kept } = useAgentStore.getState();
  const team = kept[projectId];
  if (team === undefined || shown === projectId) return;
  useAgentStore.setState({
    projectId,
    agents: team.agents,
    roles: team.roles,
    models: team.models ?? [],
    arrived: new Set(),
    loaded: false,
    cached: true,
    failure: null,
  });
}

/**
 * Shows a project's list. Only a list that follows one of the same project, the kept one too, has
 * arrivals, such as a hire.
 */
function showListed(projectId: string, listed: Listed): void {
  const before = useAgentStore.getState();
  const known = new Set(before.agents.map((agent) => agent.agentId));
  const arrived =
    (before.loaded || before.cached) && before.projectId === projectId
      ? new Set(listed.agents.map((agent) => agent.agentId).filter((id) => !known.has(id)))
      : new Set<string>();
  useAgentStore.setState({
    projectId,
    agents: listed.agents,
    roles: listed.roles,
    loaded: true,
    cached: false,
    failure: null,
    arrived,
    models: listed.models ?? [],
    answered: { ...before.answered, [projectId]: listed },
  });
}

/**
 * Empties a list that belongs to another project once the asked project's list failed, so its
 * agents never show, or join a conversation, under the asked project while it tries again. A
 * failed list of the shown project keeps its agents.
 */
function leaveOtherProject(projectId: string): void {
  if (useAgentStore.getState().projectId === projectId) return;
  useAgentStore.setState({
    projectId,
    agents: [],
    roles: [],
    models: [],
    arrived: new Set(),
    loaded: false,
    cached: false,
    failure: null,
  });
}
