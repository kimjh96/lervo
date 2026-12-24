// This host's places, processes, and directories for the bound on resting output (ADR-0888).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { promisify } from "node:util";

import { listConversationCheckouts } from "@lervo/agent-workforce";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { tagged, toolMarks } from "./conversation-worktree-marks.js";
import {
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
  readHostedLaunchFile,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import { madeWorktrees } from "./made-worktrees.js";
import { outputMarkMemory } from "./output-mark-memory.js";
import { processDirectories, worksIn } from "./process-directories.js";
import {
  boundRestingOutput,
  type OutputPlace,
  type PlaceLook,
  type RestingOutputLimits,
  type RestingOutputOutcome,
  type RestingOutputPort,
} from "./resting-output.js";
import { runGit } from "./workspace-base-git.js";
import { listWorktrees } from "./workspace-start-effects.js";
import { ignoredEntries, listed } from "./worktree-listing.js";

const execute = promisify(execFile);
/** Where a cleared directory goes first, in the worktree's own Git directory. */
const CLEARED = "lervo-cleared-output";

const real = (path: string) => realpath(path).catch(() => path);
/** When the path itself last changed; 0 when nothing stands there. */
const changedAt = (path: string) =>
  lstat(path).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0,
  );
const latest = (times: readonly number[]) => times.reduce((a, b) => Math.max(a, b), 0);
const gitDirectory = (worktree: string) => runGit(worktree, ["rev-parse", "--absolute-git-dir"]);

/** The launch records of this host. One that does not read may name a place, so none is used. */
async function launchRecords(): Promise<HostedLaunchRecord[]> {
  const file = await readHostedLaunchFile(hostedLaunchRecordsPath(), "kept");
  const records = file.status === "read" ? file.entries.filter(isHostedLaunchRecord) : [];
  if (file.status !== "read" || records.length < file.entries.length)
    throw new Error("The launch records could not be read.");
  return records;
}

/** One project's places: the worktrees Lervo made, each with those registered inside it. */
async function placesOf(
  { projectId, repositoryRoot }: { projectId: string; repositoryRoot: string },
  records: readonly HostedLaunchRecord[],
): Promise<OutputPlace[]> {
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
  return made
    .filter(([worktree]) => paths.includes(worktree))
    .map(([worktree, branch]) => ({
      worktree,
      worktrees: [worktree, ...paths.filter((path) => path.startsWith(`${worktree}${sep}`))],
      usedAt: latest([
        ...records
          .filter((record) => record.projectId === projectId && record.branch === branch)
          .map(({ preparedAt }) => Date.parse(preparedAt)),
        ...checkouts
          .filter(({ path }) => path === worktree)
          .map(({ updatedAt }) => Date.parse(updatedAt)),
      ]),
    }));
}

/** When a tool last wrote at the top of a directory it marked, or the directory itself changed. */
async function writtenAt(directory: string): Promise<number> {
  const entries = await readdir(directory);
  const times = await Promise.all(entries.map((entry) => changedAt(resolve(directory, entry))));
  return latest([await changedAt(directory), ...times]);
}

/**
 * The last sign of use of one worktree, and its output: each directory a tool marked, or that holds
 * only what a tag covered at the same path in this repository.
 */
async function lookAt(worktree: string): Promise<PlaceLook> {
  const git = await gitDirectory(worktree);
  // What a pass that was stopped had moved out is of no use to anyone.
  await rm(resolve(git, CLEARED), { recursive: true, force: true }).catch(() => undefined);
  const isMarked = await toolMarks(worktree, new Set(await listed(worktree, "--cached")));
  const memory = await outputMarkMemory(worktree);
  const marked: { worktree: string; path: string }[] = [];
  const times = [
    await changedAt(resolve(git, "index")),
    await changedAt(resolve(git, "logs/HEAD")),
  ];
  for (const path of await ignoredEntries(worktree)) {
    if (!path.endsWith("/")) continue;
    if (await isMarked(path)) {
      if (await tagged(resolve(worktree, path))) await memory.learn(path);
    } else if (!(await memory.covers(path))) continue;
    marked.push({ worktree, path });
    times.push(await writtenAt(resolve(worktree, path)));
  }
  await memory.keep();
  return { usedAt: latest(times), marked };
}

function restingOutputPort(): RestingOutputPort {
  return {
    async places() {
      const records = await launchRecords();
      const places: OutputPlace[] = [];
      let unread = 0;
      for (const entry of await listRegisteredRepositories(defaultRepositoryRegistryPath()))
        await placesOf(entry, records).then(
          (found) => places.push(...found),
          () => (unread += 1),
        );
      return { places, unread };
    },
    async processes() {
      const directories = await processDirectories();
      return (worktree) => worksIn(directories, worktree);
    },
    async look({ worktrees }) {
      const looks: PlaceLook[] = [];
      for (const worktree of worktrees) looks.push(await lookAt(worktree));
      return {
        usedAt: latest(looks.map(({ usedAt }) => usedAt)),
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
      const cleared = resolve(await gitDirectory(worktree), CLEARED);
      await mkdir(cleared, { recursive: true });
      // Moved in one step first: a pass that is stopped never leaves half a directory in place.
      await rename(resolve(worktree, path), resolve(cleared, randomUUID()));
      await rm(cleared, { recursive: true, force: true });
    },
    now: () => Date.now(),
  };
}

/** One pass over this host. */
export function boundHostRestingOutput(
  limits?: RestingOutputLimits,
): Promise<RestingOutputOutcome> {
  return boundRestingOutput(restingOutputPort(), limits);
}
