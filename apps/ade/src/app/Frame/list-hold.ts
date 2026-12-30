import { useEffect, useState } from "react";

import { managesAgents, teamShown, useAgentStore } from "../../features/agents";
import { useConnectionStore } from "../../features/connection";
import { useCurrentProject } from "../../features/projects";
import { useWorkspaceStore } from "../../features/workspaces";
import type { ConnectionState } from "../../ports";

/**
 * The longest the conversations wait for the team above them, counted from when they could show.
 * After it they show, and agents that come later open their space as a live arrival.
 */
export const teamHoldMs = 2_000;

/** What the sidebar's rows wait for: the first lists, or the current project's team. */
export type ListHold = "lists" | "team";

/**
 * What the sidebar's rows still wait for before they first show, or null (ADE motion, "Launch").
 * A failed list or an unavailable session host holds nothing, so what is known shows beside why
 * the rest does not. Kept lists without a project say nothing yet: the core decides whether this is
 * the first run.
 */
export function listHold(state: {
  readonly connection: ConnectionState;
  readonly loaded: boolean;
  readonly cached: boolean;
  readonly listFailure: string | null;
  readonly projectId: string | null;
  readonly advertised: readonly string[] | null;
  readonly teamShown: boolean;
}): ListHold | null {
  if (state.connection === "unavailable" || state.listFailure !== null) return null;
  if (!state.loaded && !(state.cached && state.projectId !== null)) return "lists";
  if (state.projectId === null || state.teamShown) return null;
  return state.advertised === null || managesAgents(state.advertised) ? "team" : null;
}

/**
 * Whether the sidebar's rows show, and whether its line names the wait. The rows hold only before
 * they first show, and not at all while the sidebar is folded with nothing to list: they come with
 * the first project.
 */
export function useListHold(folded: boolean): { shown: boolean; waiting: boolean } {
  const connection = useConnectionStore((store) => store.state);
  const loaded = useWorkspaceStore((store) => store.loaded);
  const cached = useWorkspaceStore((store) => store.cached);
  const listFailure = useWorkspaceStore((store) => store.listFailure);
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const projectId = useCurrentProject()?.projectId ?? null;
  const team = useAgentStore((store) => teamShown(store, advertised, projectId));
  const hold = listHold({
    connection,
    loaded,
    cached,
    listFailure,
    projectId,
    advertised,
    teamShown: team,
  });
  const [released, setReleased] = useState(false);
  if (!released && hold === null) setReleased(true);
  const [shown, setShown] = useState(false);
  if (!shown && released && !folded) setShown(true);

  const holdsTeam = !released && hold === "team";
  useEffect(() => {
    if (!holdsTeam) return;
    const timer = setTimeout(() => setReleased(true), teamHoldMs);
    return () => clearTimeout(timer);
  }, [holdsTeam]);
  // Until the session host is connected, the footer names the wait for it.
  const waiting = holdsTeam || (!released && !folded && connection === "connected");
  return { shown, waiting };
}
