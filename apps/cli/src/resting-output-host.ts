// This host's places, processes, and directories for the bound on resting output (ADR-0888).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { hostAgentPlaces, type AgentPlace } from "./agent-places.js";
import {
  clearedCarriedOutput,
  closedWorktreePlaces,
  isClosedPlace,
  lookAtClosedPlace,
  type ClosedPlace,
} from "./closed-worktree-places.js";
import { processDirectories, worksIn } from "./process-directories.js";
import {
  boundRestingOutput,
  type PlaceLook,
  type RestingOutputLimits,
  type RestingOutputOutcome,
  type RestingOutputPort,
} from "./resting-output.js";
import { clearedOutputIn, lookAtWorktree } from "./worktree-use.js";

const execute = promisify(execFile);

type HostPlace = AgentPlace | ClosedPlace;

/** The places agents rest in, and those of the worktrees that closed (ADR-1122). */
async function hostPlaces(): Promise<{ places: HostPlace[]; unread: number }> {
  const [standing, closed] = await Promise.all([hostAgentPlaces(), closedWorktreePlaces()]);
  return {
    places: [...standing.places, ...closed.places],
    unread: standing.unread + closed.unread,
  };
}

function restingOutputPort(): RestingOutputPort<HostPlace> {
  return {
    places: hostPlaces,
    async processes() {
      const directories = await processDirectories();
      return (worktree) => worksIn(directories, worktree);
    },
    async look(place) {
      if ("closedHead" in place) return lookAtClosedPlace(place);
      const looks: PlaceLook[] = [];
      for (const worktree of place.worktrees) looks.push(await lookAtWorktree(worktree));
      return {
        usedAt: Math.max(0, ...looks.map(({ usedAt }) => usedAt)),
        marked: looks.flatMap(({ marked }) => marked),
      };
    },
    async measure({ worktree, path }) {
      const { stdout } = await execute("du", ["-sk", "--", resolve(worktree, path)]);
      const kibibytes = Number.parseInt(stdout, 10);
      if (!Number.isFinite(kibibytes)) throw new Error("The directory could not be measured.");
      return kibibytes * 1024;
    },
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
