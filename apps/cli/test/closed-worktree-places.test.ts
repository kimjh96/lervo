// What a close carried out of a worktree, within the bound on resting output (ADR-1122).
import { access, appendFile, chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  carriedDirectories,
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "../src/conversation-cleanup-report.js";
import { boundHostRestingOutput } from "../src/resting-output-host.js";
import { closeWorktree } from "../src/worktree-closing.js";
import { ignoredEntries } from "../src/worktree-listing.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n";
/** Everything at rest goes, and nothing needs to have rested. */
const ALL = { boundBytes: 0, restMs: 0 };
/** Looks at every place and clears nothing. */
const LOOK = { boundBytes: Number.POSITIVE_INFINITY, restMs: 0 };

const stands = (...path: string[]) =>
  access(resolve(...path)).then(
    () => true,
    () => false,
  );

async function output(directory: string, parts: readonly string[]): Promise<void> {
  for (const part of parts) {
    await mkdir(resolve(directory, part), { recursive: true });
    await writeFile(resolve(directory, part, "built"), "x".repeat(10_000));
  }
}

let fixture: ClaimFixture;
beforeEach(async () => {
  fixture = await claimFixture();
  await appendFile(resolve(fixture.repository, ".git/info/exclude"), "/out*/\n");
  const third = await fixture.startConversation("Output", "Remi");
  // Two worktrees teach the repository what a tool puts into `out`; then theirs is gone.
  for (const { worktree } of [fixture.first, third]) {
    await output(resolve(worktree, "out"), ["debug", "wheels"]);
    await writeFile(resolve(worktree, "out/CACHEDIR.TAG"), TAG);
  }
  await boundHostRestingOutput(LOOK);
  for (const { worktree } of [fixture.first, third])
    await rm(resolve(worktree, "out"), { recursive: true });
}, 60_000);
afterEach(() => fixture.cleanup());

/** Closes the second conversation's worktree with these directories carried out of it. */
async function close(carry: readonly string[], beforeItGoes = async () => {}): Promise<string> {
  const { repository, second } = fixture;
  const report = conversationCleanupReportPath();
  const closed = await closeWorktree(
    { report, files: closedWorktreeFilesDirectory() },
    { workspaceId: second.workspaceId, projectId: "prj_test", branch: "main" },
    { root: repository, title: "Retry budget", worktree: second.worktree, carry, commits: [] },
    async () => {
      await beforeItGoes();
      await git(repository, "worktree", "remove", "--force", second.worktree);
    },
  );
  expect(closed).toBe("removed");
  const reading = await readConversationCleanupReport(report);
  if (reading.status !== "read") throw new Error(reading.status);
  return carriedDirectories(reading.report.removed.at(-1)!.worktrees[0]!)[0]!;
}

it("clears what tags covered of a closed worktree, and keeps the rest whole", async () => {
  const { worktree } = fixture.second;
  await output(resolve(worktree, "out"), ["debug", "wheels"]);
  await output(resolve(worktree, "out-other"), ["debug"]);
  const carried = await close(["out/", "out-other/"]);

  expect(await boundHostRestingOutput(ALL)).toMatchObject({
    after: 0,
    cleared: 1,
    unread: 0,
    failed: 0,
  });
  expect(await stands(carried, "out")).toBe(false);
  expect(await stands(carried, "out-other/debug/built")).toBe(true);
  expect(await stands(closedWorktreeFilesDirectory(), "cleared-output")).toBe(false);
}, 60_000);

it("deletes what a stopped pass had moved out, and counts it as failed when it stays", async () => {
  const files = closedWorktreeFilesDirectory();
  const leftover = resolve(files, "cleared-output/moved");
  await output(leftover, ["debug"]);
  await chmod(leftover, 0o500);
  expect(await boundHostRestingOutput(LOOK)).toMatchObject({ cleared: 0, failed: 1 });
  await chmod(leftover, 0o700);
  expect(await boundHostRestingOutput(LOOK)).toMatchObject({ cleared: 0, failed: 0 });
  expect(await stands(files, "cleared-output")).toBe(false);
}, 60_000);

it("keeps carried output that holds one entry no tag covered", async () => {
  const { worktree } = fixture.second;
  await output(resolve(worktree, "out"), ["debug"]);
  await writeFile(resolve(worktree, "out/notes.txt"), "only here");
  const carried = await close(["out/"]);

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ before: 0, cleared: 0, failed: 0 });
  expect(await stands(carried, "out/debug/built")).toBe(true);
  expect(await stands(carried, "out/notes.txt")).toBe(true);
}, 60_000);

it("leaves a directory outside that a carried link leads to", async () => {
  const { repository, first, second } = fixture;
  await appendFile(resolve(repository, ".git/info/exclude"), "/cache\n");
  const { worktree: other } = await fixture.startConversation("Cache", "Noel");
  for (const worktree of [first.worktree, other]) {
    await output(resolve(worktree, "cache/out"), ["debug"]);
    await writeFile(resolve(worktree, "cache/out/CACHEDIR.TAG"), TAG);
    // Something tracked beside it, so that Git names the directory inside.
    await writeFile(resolve(worktree, "cache/note"), "tracked");
    await git(worktree, "add", "-f", "cache/note");
  }
  await boundHostRestingOutput(LOOK);
  for (const worktree of [first.worktree, other])
    await rm(resolve(worktree, "cache/out"), { recursive: true });
  const live = resolve(repository, "../live");
  await output(resolve(live, "out"), ["debug"]);
  await symlink(live, resolve(second.worktree, "cache"));
  const carried = await close(["cache"]);

  expect(await stands(carried, "cache/out/debug/built")).toBe(true);
  expect(await boundHostRestingOutput(ALL)).toMatchObject({ before: 0, cleared: 0, failed: 0 });
  expect(await stands(live, "out/debug/built")).toBe(true);
}, 60_000);

it("keeps a file carried alone out of a directory that also held tracked ones", async () => {
  const { worktree } = fixture.second;
  await output(resolve(worktree, "out"), ["debug"]);
  await git(worktree, "add", "-f", "out/debug/built");
  await git(worktree, "commit", "-m", "track what was built");
  await writeFile(resolve(worktree, "out/debug/only-copy.txt"), "only here");
  const carry = (await ignoredEntries(worktree)).filter((path) => path.startsWith("out"));
  expect(carry).toEqual(["out/debug/only-copy.txt"]);
  const carried = await close(carry);

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ before: 0, cleared: 0, failed: 0 });
  expect(await stands(carried, "out/debug/only-copy.txt")).toBe(true);
}, 60_000);

it("leaves the files of a worktree whose close goes on", async () => {
  await output(resolve(fixture.second.worktree, "out"), ["debug"]);
  const carried = await close(["out/"], async () => {
    expect(await stands(fixture.second.worktree, "out")).toBe(false);
    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, failed: 0 });
  });
  expect(await stands(carried, "out/debug/built")).toBe(true);
}, 60_000);

it("counts a close within the rest time as recent and says when it can have rested", async () => {
  await output(resolve(fixture.second.worktree, "out"), ["debug"]);
  const carried = await close(["out/"]);
  const outcome = await boundHostRestingOutput({ boundBytes: 0, restMs: 60_000 });

  // The two worktrees that still stand were used just now too.
  expect(outcome).toMatchObject({ cleared: 0, recent: 3 });
  expect(outcome.restsAt).toBeGreaterThan(Date.now());
  expect(await stands(carried, "out/debug/built")).toBe(true);
}, 60_000);

it("clears nothing of closed worktrees and says so while the report does not read", async () => {
  await output(resolve(fixture.second.worktree, "out"), ["debug"]);
  const carried = await close(["out/"]);
  await writeFile(conversationCleanupReportPath(), "{", { mode: 0o600 });

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, unread: 1 });
  expect(await stands(carried, "out/debug/built")).toBe(true);
}, 60_000);
