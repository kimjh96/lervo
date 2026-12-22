// Closing the places agents left (ADR-0869): once each time the resident core starts, over every
// registered repository, by the rules a finished conversation closes by. Nothing looks by the clock.
import { realpath } from "node:fs/promises";
import { basename } from "node:path";

import { listConversationCheckouts } from "@lervo/agent-workforce";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { CommandFailure, errorCode } from "./command-error-output.js";
import { conversationHoldsWork, readWork } from "./conversation-work.js";
import { hostedLaunchEvictions } from "./hosted-launch-evictions.js";
import {
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
  readHostedLaunchFile,
} from "./hosted-launch-records.js";
import { closeUnusedPlace, HOSTED_BRANCH, type UnusedPlace } from "./hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "./hosted-workspace-retire-effects.js";
import { unusedPlaces, type UnusedPlaces } from "./unused-agent-places.js";
import { workspacePathFor } from "./workspace-start.js";
import { listWorktrees } from "./workspace-start-effects.js";
import { worktreesIn } from "./workspace-worktree.js";

/** The most places one start of the core closes; the next start goes on. */
export const MAXIMUM_PLACES_PER_START = 32;

export interface UnusedPlaceClosing {
  /** The registered repositories, by project ID. */
  projects(): Promise<readonly string[]>;
  find(projectId: string): Promise<UnusedPlaces>;
  /** Closes the place; `kept` says its worktree was left and listed. */
  close(place: UnusedPlace, assertUnused: () => Promise<void>): Promise<"closed" | "kept">;
}

export interface UnusedPlaceOutcome {
  readonly closed: number;
  /** Left, with the reason in the owner's list. */
  readonly kept: number;
  /** Taken up again before it closed. */
  readonly used: number;
  /** Worktrees nothing says whose they were. */
  readonly unowned: number;
  /** Projects whose places could not be read, so nothing of them was closed. */
  readonly unread: number;
  /** Places past the bound of one start. */
  readonly waiting: number;
}

export async function closeUnusedPlaces(port: UnusedPlaceClosing): Promise<UnusedPlaceOutcome> {
  const outcome = { closed: 0, kept: 0, used: 0, unowned: 0, unread: 0, waiting: 0 };
  let tried = 0;
  for (const projectId of await port.projects()) {
    const found = await port.find(projectId).catch(() => null);
    if (found === null) {
      outcome.unread += 1;
      continue;
    }
    outcome.unowned += found.unowned.length;
    for (const unused of found.unused) {
      if (tried >= MAXIMUM_PLACES_PER_START) {
        outcome.waiting += 1;
        continue;
      }
      tried += 1;
      const assertUnused = async () => {
        const now = await port.find(projectId);
        if (now.unused.some(({ worktree }) => worktree === unused.worktree)) return;
        throw new CommandFailure("place_in_use", "A session works in the place again.", {
          workspaceId: unused.place.workspaceId,
        });
      };
      const became = await port
        .close(unused, assertUnused)
        .catch((error: unknown) => (errorCode(error) === "place_in_use" ? "used" : "kept"));
      outcome[became] += 1;
    }
  }
  return outcome;
}

const real = (path: string) => realpath(path).catch(() => path);

/** One project's places as they are now. Whatever cannot be read throws, and counts as in use. */
async function findUnusedPlaces(projectId: string, root: string): Promise<UnusedPlaces> {
  const path = hostedLaunchRecordsPath();
  const file = await readHostedLaunchFile(path, "kept");
  if (file.status !== "read") throw new Error("The launch records could not be read.");
  const records = file.entries.filter(isHostedLaunchRecord);
  // A record that does not read may name a worktree here, which would then read as nobody's.
  if (records.length < file.entries.length) throw new Error("A launch record is malformed.");
  const listing = await listWorktrees(root);
  const worktreeOf = new Map<string, string>();
  const branches = records.filter((own) => own.projectId === projectId).map((own) => own.branch);
  for (const [branch, worktree] of await worktreesIn(listing, root, branches))
    worktreeOf.set(branch, await real(worktree));
  const made = new Map<string, string>();
  for (const listed of listing.paths) {
    const branch = `lervo/${basename(listed)}`;
    const worktree = await real(listed);
    if (HOSTED_BRANCH.test(branch) && (await real(workspacePathFor(root, branch))) === worktree)
      made.set(worktree, branch);
  }
  const checkouts = await Promise.all(
    (await listConversationCheckouts(root)).map(async (checkout) => ({
      ...checkout,
      path: await real(checkout.path),
    })),
  );
  const evictions = await hostedLaunchEvictions(path);
  const ledger = await readWork(root);
  return unusedPlaces({
    projectId,
    records,
    evicted: new Set(evictions.flatMap((note) => [note.workspaceId, note.conversationId])),
    checkouts,
    worktreeOf,
    made,
    holdsWork: (conversationId) => conversationHoldsWork(ledger, conversationId),
    now: new Date(),
  });
}

/** The closing with this host's records, repositories, and worktrees. */
export function hostUnusedPlaceClosing(): UnusedPlaceClosing {
  const roots = new Map<string, string>();
  const effects = hostedWorkspaceRetireEffects();
  return {
    async projects() {
      for (const entry of await listRegisteredRepositories(defaultRepositoryRegistryPath()))
        roots.set(entry.projectId, entry.repositoryRoot);
      return [...roots.keys()];
    },
    find: (projectId) => findUnusedPlaces(projectId, roots.get(projectId)!),
    async close(unused, assertUnused) {
      const { worktree } = await closeUnusedPlace(unused, effects, assertUnused);
      return worktree === "kept" ? "kept" : "closed";
    },
  };
}
