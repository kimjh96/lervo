import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, appendFile, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { listConversationWorkspaceGenerations } from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";

import { hostedLaunchRecordsPath, type HostedLaunchRecord } from "../src/hosted-launch-records.js";
import { boundHostRestingOutput } from "../src/resting-output-host.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n";
/** Everything at rest goes, and nothing needs to have rested. */
const ALL = { boundBytes: 0, restMs: 0 };

const stands = (...path: string[]) =>
  access(resolve(...path)).then(
    () => true,
    () => false,
  );

async function output(directory: string, tag: boolean): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "built"), "x".repeat(10_000));
  if (tag) await writeFile(resolve(directory, "CACHEDIR.TAG"), TAG);
}

let fixture: ClaimFixture;
beforeEach(async () => {
  fixture = await claimFixture();
  // Shared by every worktree of the repository.
  await appendFile(resolve(fixture.repository, ".git/info/exclude"), "/out*/\n/copies/\n");
});
afterEach(async () => {
  vi.useRealTimers();
  await fixture.cleanup();
});

it("clears only marked output, in Lervo's worktrees and those made inside them", async () => {
  const { repository, first } = fixture;
  const copy = resolve(first.worktree, "copies/task");
  const gone = resolve(first.worktree, "copies/gone");
  await git(first.worktree, "worktree", "add", "--detach", copy);
  await git(first.worktree, "worktree", "add", "--detach", gone);
  await git(first.worktree, "worktree", "lock", gone);
  await rm(gone, { recursive: true });
  await output(resolve(first.worktree, "out-marked"), true);
  await output(resolve(first.worktree, "out-plain"), false);
  await output(resolve(first.worktree, "untracked"), true);
  await output(resolve(copy, "out-marked"), true);
  await writeFile(resolve(copy, "note.txt"), "only here");
  // The owner's own checkout is not a place of an agent.
  await output(resolve(repository, "out-marked"), true);
  await output(resolve(first.worktree, "out-holds"), true);
  await git(first.worktree, "init", "-q", resolve(first.worktree, "out-holds/repo"));

  const outcome = await boundHostRestingOutput(ALL);

  expect(outcome).toMatchObject({ after: 0, cleared: 2, inUse: 0, unread: 0, failed: 0 });
  expect(outcome.before).toBeGreaterThan(0);
  expect(await stands(first.worktree, "out-marked")).toBe(false);
  expect(await stands(copy, "out-marked")).toBe(false);
  for (const kept of [
    [first.worktree, "out-plain/built"],
    [first.worktree, "untracked/built"],
    [first.worktree, "out-holds/built"],
    [copy, "note.txt"],
    [repository, "out-marked/built"],
  ])
    expect(await stands(...kept), kept.join("/")).toBe(true);
  const own = await git(first.worktree, "rev-parse", "--absolute-git-dir");
  expect(await stands(own, "lervo-cleared-output")).toBe(false);
}, 60_000);

it("leaves a place a process works in, and one used within the rest time", async () => {
  const { first, second } = fixture;
  await output(resolve(first.worktree, "out-marked"), true);
  await output(resolve(second.worktree, "out-marked"), true);
  const working = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    cwd: first.worktree,
    stdio: "ignore",
  });
  await once(working, "spawn");
  try {
    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, inUse: 1 });
  } finally {
    working.kill();
    await once(working, "exit");
  }
  expect(await stands(first.worktree, "out-marked/built")).toBe(true);
  expect(await stands(second.worktree, "out-marked")).toBe(false);
  expect(await boundHostRestingOutput({ boundBytes: 0, restMs: 60_000 })).toMatchObject({
    cleared: 0,
    recent: 2,
  });
  expect(await stands(first.worktree, "out-marked/built")).toBe(true);
}, 60_000);

const HOUR_MS = 60 * 60 * 1000;

async function editLaunchRecords(
  edit: (records: HostedLaunchRecord[]) => readonly unknown[],
): Promise<void> {
  const path = hostedLaunchRecordsPath();
  const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
  await writeFile(path, JSON.stringify({ ...file, records: edit(file.records) }), { mode: 0o600 });
}

const touch = (path: string) => utimes(path, new Date(), new Date());
const gitFile = async (worktree: string, name: string) =>
  resolve(await git(worktree, "rev-parse", "--absolute-git-dir"), name);

/** Each sign that something used the first conversation's worktree, made to say "now". */
const SIGNS: readonly [string, (fixture: ClaimFixture) => Promise<void>][] = [
  [
    "a session prepared in it",
    ({ first }) =>
      editLaunchRecords((records) =>
        records.map((record) =>
          record.workspaceId === first.workspaceId
            ? { ...record, preparedAt: new Date().toISOString() }
            : record,
        ),
      ),
  ],
  [
    "a change of its coordination record",
    async ({ repository, first }) => {
      const { workspaces } = await resolveRepositoryCoordinationHome(repository);
      const own = await listConversationWorkspaceGenerations(repository, first.workspaceId);
      for (const record of own)
        await writeFile(
          resolve(workspaces, `${record.workspaceId}.json`),
          JSON.stringify({ ...record, updatedAt: new Date().toISOString() }),
          { mode: 0o600 },
        );
    },
  ],
  ["a write of its Git index", async ({ first }) => touch(await gitFile(first.worktree, "index"))],
  ["a move of its HEAD", async ({ first }) => touch(await gitFile(first.worktree, "logs/HEAD"))],
  [
    "a write at the top of a marked directory",
    ({ first }) => touch(resolve(first.worktree, "out-marked/built")),
  ],
];

it.each(SIGNS)(
  "takes %s alone as use of the place",
  async (_sign, use) => {
    const { first, second } = fixture;
    await output(resolve(first.worktree, "out-marked"), true);
    await output(resolve(second.worktree, "out-marked"), true);
    // Every sign of both places is two hours old from here on, except the one `use` makes.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * HOUR_MS });
    await use(fixture);

    expect(await boundHostRestingOutput({ boundBytes: 0, restMs: HOUR_MS })).toMatchObject({
      cleared: 1,
      recent: 1,
      unread: 0,
      failed: 0,
    });
    expect(await stands(first.worktree, "out-marked/built")).toBe(true);
    expect(await stands(second.worktree, "out-marked")).toBe(false);
  },
  60_000,
);

it("clears nothing on this host while one launch record is damaged", async () => {
  const { first, second } = fixture;
  await output(resolve(first.worktree, "out-marked"), true);
  await output(resolve(second.worktree, "out-marked"), true);
  await editLaunchRecords((records) => [...records, { workspaceId: first.workspaceId }]);

  await expect(boundHostRestingOutput(ALL)).rejects.toThrow(
    "The launch records could not be read.",
  );
  expect(await stands(first.worktree, "out-marked/built")).toBe(true);
  expect(await stands(second.worktree, "out-marked/built")).toBe(true);
}, 60_000);
