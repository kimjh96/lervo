// The places of this host's agents: the worktrees Lervo made, each with the registered worktrees
// inside it, whose it is, and when a session last used it. It only reads.
import { realpath } from "node:fs/promises";
import { sep } from "node:path";

import { listConversationCheckouts } from "@lervo/agent-workforce";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
  readHostedLaunchFile,
  type HostedLaunchRecord,
  type HostedPlace,
} from "./hosted-launch-records.js";
import { madeWorktrees } from "./made-worktrees.js";
import type { BesideWorktree, OutputPlace } from "./resting-output.js";
import { listWorktrees } from "./workspace-start-effects.js";

export interface AgentPlace extends OutputPlace {
  /** Null when no launch record names the place, and not exactly one conversation is checked out. */
  readonly owner: HostedPlace | null;
}

const real = (path: string) => realpath(path).catch(() => path);

/** The launch records of this host. One that does not read may name a place, so none is used. */
async function launchRecords(): Promise<HostedLaunchRecord[]> {
  const file = await readHostedLaunchFile(hostedLaunchRecordsPath(), "kept");
  const records = file.status === "read" ? file.entries.filter(isHostedLaunchRecord) : [];
  if (file.status !== "read" || records.length < file.entries.length)
    throw new Error("The launch records could not be read.");
  return records;
}

/** Whose place it is: its newest launch record says, or else the one conversation checked out there. */
function ownerOf(
  place: Pick<HostedPlace, "projectId" | "branch">,
  launches: readonly HostedLaunchRecord[],
  checkouts: readonly { readonly conversationId: string }[],
): HostedPlace | null {
  // The records are oldest first.
  const latest = launches.at(-1);
  if (latest !== undefined) return latest;
  const [workspaceId, ...others] = new Set(checkouts.map(({ conversationId }) => conversationId));
  return workspaceId === undefined || others.length > 0 ? null : { ...place, workspaceId };
}

/** The places of one project or more, and the registered worktrees that are in none of them. */
interface HostWorktrees {
  readonly places: readonly AgentPlace[];
  readonly beside: readonly BesideWorktree[];
}

/** One project's places: the worktrees Lervo made, each with those registered inside it. */
async function placesOf(
  { projectId, repositoryRoot }: { projectId: string; repositoryRoot: string },
  records: readonly HostedLaunchRecord[],
): Promise<HostWorktrees> {
  const listing = await listWorktrees(repositoryRoot);
  // A readable repository lists its main worktree at least.
  if (listing.paths.size === 0) throw new Error("The worktrees could not be listed.");
  const [paths, checkouts] = await Promise.all([
    // Git lists a worktree whose folder is gone until it prunes the entry.
    Promise.all([...listing.paths].map((path) => realpath(path).catch(() => null))).then((found) =>
      found.filter((path) => path !== null),
    ),
    listConversationCheckouts(repositoryRoot).then((found) =>
      Promise.all(found.map(async (own) => ({ ...own, path: await real(own.path) }))),
    ),
  ]);
  const made = [...(await madeWorktrees(listing, repositoryRoot))];
  const places = made
    .filter(([worktree]) => paths.includes(worktree))
    .map(([worktree, branch]) => {
      const launches = records.filter(
        (record) => record.projectId === projectId && record.branch === branch,
      );
      const own = checkouts.filter(({ path }) => path === worktree);
      return {
        worktree,
        worktrees: [worktree, ...paths.filter((path) => path.startsWith(`${worktree}${sep}`))],
        usedAt: Math.max(
          0,
          ...launches.map(({ preparedAt }) => Date.parse(preparedAt)),
          ...own.map(({ updatedAt }) => Date.parse(updatedAt)),
        ),
        repositoryRoot,
        owner: ownerOf({ projectId, branch }, launches, own),
      };
    });
  const within = new Set(places.flatMap(({ worktrees }) => worktrees));
  const beside = paths.filter((path) => !within.has(path));
  return { places, beside: beside.map((worktree) => ({ worktree, repositoryRoot })) };
}

/** Every place on this host; `unread` counts the projects whose places could not be read. */
export async function hostAgentPlaces(): Promise<HostWorktrees & { readonly unread: number }> {
  const records = await launchRecords();
  const found: HostWorktrees[] = [];
  let unread = 0;
  for (const entry of await listRegisteredRepositories(defaultRepositoryRegistryPath()))
    await placesOf(entry, records).then(
      (own) => found.push(own),
      () => (unread += 1),
    );
  return {
    places: found.flatMap(({ places }) => places),
    beside: found.flatMap(({ beside }) => beside),
    unread,
  };
}
