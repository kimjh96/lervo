// This host's places, processes, and directories for the bound on resting output (ADR-0888).
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { hostAgentPlaces, type AgentPlace } from "./agent-places.js";
import {
  clearedCarriedOutput,
  closedWorktreePlaces,
  isClosedPlace,
  lookAtClosedPlace,
  type ClosedPlace,
} from "./closed-worktree-places.js";
import { outputContents } from "./output-contents.js";
import { directoriesInUse } from "./process-directories.js";
import {
  boundRestingOutput,
  type RestingOutputLimits,
  type RestingOutputOutcome,
  type RestingOutputPort,
} from "./resting-output.js";
import { clearedOutputIn, isGone, lookAgain, lookAtLinks, lookAtOutput } from "./worktree-use.js";

type HostPlace = AgentPlace | ClosedPlace;

/** The places agents rest in, and those of the worktrees that closed (ADR-1122). */
async function hostPlaces() {
  const [standing, closed] = await Promise.all([hostAgentPlaces(), closedWorktreePlaces()]);
  return {
    places: [...standing.places, ...closed.places] satisfies HostPlace[],
    beside: standing.beside,
    unread: standing.unread + closed.unread,
  };
}

function restingOutputPort(): RestingOutputPort<HostPlace> {
  return {
    places: hostPlaces,
    processes: directoriesInUse,
    async look(place, worktree) {
      if (!("closedHead" in place))
        // What prepared or recorded the place is a use of the place itself, not of those inside it.
        return lookAtOutput(worktree, worktree === place.worktree ? place.usedAt : 0);
      // Nobody works there, so no link of it is anyone's.
      const use = { directory: worktree, at: place.usedAt };
      return { outputs: await lookAtClosedPlace(place), use, leadsTo: [] };
    },
    lookAtLinks,
    isGone,
    async lookAgain(place, output) {
      if (!("closedHead" in place)) return lookAgain(output);
      const found = await lookAtClosedPlace(place);
      return found.some(({ path }) => path === output.path) ? output.uses : null;
    },
    contents: ({ worktree, path }) => outputContents(resolve(worktree, path)),
    async clear({ worktree, path }) {
      const cleared = isClosedPlace(worktree)
        ? clearedCarriedOutput()
        : await clearedOutputIn(worktree);
      await mkdir(cleared, { recursive: true });
      // Moved in one step first: a pass that is stopped never leaves half a directory in place.
      await rename(resolve(worktree, path), resolve(cleared, randomUUID()));
      await rm(cleared, { recursive: true, force: true });
    },
    now: () => Date.now(),
  };
}

/** One pass over this host. */
export async function boundHostRestingOutput(
  limits?: RestingOutputLimits,
): Promise<RestingOutputOutcome> {
  // What a pass that was stopped had moved out of a closed worktree's files is of no use to anyone.
  const leftover = await rm(clearedCarriedOutput(), { recursive: true, force: true }).then(
    () => 0,
    () => 1,
  );
  const outcome = await boundRestingOutput(restingOutputPort(), limits);
  return { ...outcome, failed: outcome.failed + leftover };
}
