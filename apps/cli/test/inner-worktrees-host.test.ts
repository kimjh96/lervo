import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "../src/conversation-cleanup-report.js";
import { hostedLaunchRecordsPath } from "../src/hosted-launch-records.js";
import { closeHostInnerWorktrees } from "../src/inner-worktrees-host.js";
import { startRestingOutputPass } from "../src/resting-output-passes.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

/** Nothing needs to have rested. */
const NOW = { restMs: 0, passMs: 60_000 };

const stands = (...path: string[]) =>
  access(resolve(...path)).then(
    () => true,
    () => false,
  );

let fixture: ClaimFixture;
/** Adds a worktree inside the first conversation's place, as its agent does for a task. */
const inside = async (name: string, ...options: string[]) => {
  const path = resolve(fixture.first.worktree, "copies", name);
  await git(fixture.first.worktree, "worktree", "add", ...options, path);
  return path;
};
const removed = async () => {
  const reading = await readConversationCleanupReport(conversationCleanupReportPath());
  return reading.status === "read" ? reading.report.removed : [];
};

beforeEach(async () => {
  fixture = await claimFixture();
  // Shared by every worktree of the repository.
  await appendFile(resolve(fixture.repository, ".git/info/exclude"), "/copies/\n");
});
afterEach(async () => {
  await fixture.cleanup();
});

it("closes the landed ones inside a place, deepest first, and brings each back as it was", async () => {
  const { repository, first } = fixture;
  const branched = await inside("branched", "-b", "task/one");
  const detached = await inside("detached", "--detach");
  const deeper = resolve(detached, "copies/deeper");
  await git(detached, "worktree", "add", "--detach", deeper);
  await writeFile(resolve(branched, "run.log"), "kept words");
  const unlanded = await inside("unlanded", "-b", "task/two");
  await git(unlanded, "commit", "--allow-empty", "-m", "only here");
  await writeFile(resolve(unlanded, "two.txt"), "two");
  await git(unlanded, "add", "two.txt");
  await git(unlanded, "commit", "-m", "two");
  const dirty = await inside("dirty", "--detach");
  await writeFile(resolve(dirty, "note.txt"), "only here");
  const locked = await inside("locked", "--detach");
  await git(first.worktree, "worktree", "lock", locked);
  // The owner's own worktree is not inside a place of an agent.
  const own = resolve(fixture.root, "own");
  await git(repository, "worktree", "add", "--detach", own);

  expect(await closeHostInnerWorktrees(NOW)).toEqual({
    removed: 3,
    unlanded: 1,
    inUse: 0,
    recent: 0,
    kept: { uncommitted_changes: 1, locked: 1 },
    unowned: 0,
    unread: 0,
    waiting: 0,
    restsAt: null,
  });
  for (const gone of [branched, detached, deeper]) expect(await stands(gone), gone).toBe(false);
  for (const kept of [unlanded, resolve(dirty, "note.txt"), locked, own, first.worktree])
    expect(await stands(kept), kept).toBe(true);
  // The branch stays, and so does the conversation whose place it is.
  await git(repository, "rev-parse", "--verify", "refs/heads/task/one");
  const launches = JSON.parse(await readFile(hostedLaunchRecordsPath(), "utf8")) as {
    records: { workspaceId: string; retiredAt?: string }[];
  };
  expect(launches.records.every(({ retiredAt }) => retiredAt === undefined)).toBe(true);

  const [entry, ...others] = await removed();
  expect(others).toEqual([]);
  expect(entry).toMatchObject({ workspaceId: first.workspaceId, insidePlace: true });
  const paths = entry!.worktrees.map(({ path }) => path);
  expect(paths.toSorted()).toEqual([branched, detached, deeper].toSorted());
  expect(paths.indexOf(deeper)).toBeLessThan(paths.indexOf(detached));
  // As listed, a parent stands again before what was inside it.
  for (const command of entry!.restore) await promisify(execFile)("sh", ["-c", command]);
  expect(await readFile(resolve(branched, "run.log"), "utf8")).toBe("kept words");
  expect(await git(branched, "branch", "--show-current")).toBe("task/one");
  expect(await stands(deeper, "README.md")).toBe(true);
}, 60_000);

it("leaves one a process works in and one used within the rest, though its place is in use", async () => {
  const { first } = fixture;
  const busy = await inside("busy", "--detach");
  const idle = await inside("idle", "--detach");
  const work = async (cwd: string) => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd,
      stdio: "ignore",
    });
    await once(child, "spawn");
    return child;
  };
  const working = [await work(busy), await work(first.worktree)];
  try {
    const recent = await closeHostInnerWorktrees({ ...NOW, restMs: 60_000 });
    expect(recent).toMatchObject({ removed: 0, inUse: 1, recent: 1 });
    expect(recent.restsAt).toBeGreaterThan(Date.now());
    expect(await closeHostInnerWorktrees(NOW)).toMatchObject({ removed: 1, inUse: 1 });
  } finally {
    for (const child of working) {
      child.kill();
      await once(child, "exit");
    }
  }
  expect(await stands(busy)).toBe(true);
  expect(await stands(idle)).toBe(false);
}, 60_000);

it("closes nothing while the report that would bring it back does not read", async () => {
  const task = await inside("task", "--detach");
  await writeFile(conversationCleanupReportPath(), "not a report", { mode: 0o600 });
  expect(await closeHostInnerWorktrees(NOW)).toMatchObject({
    removed: 0,
    kept: { conversation_not_recorded: 1 },
  });
  expect(await stands(task, "README.md")).toBe(true);
  expect(await git(fixture.repository, "for-each-ref", "refs/lervo/closed")).toBe("");
}, 60_000);

it("runs the pass with Git told not to write an index it only looks at", async () => {
  const entry = resolve(fixture.root, "entry.cjs");
  await writeFile(entry, "process.stdout.write(String(process.env.GIT_OPTIONAL_LOCKS));");
  vi.stubEnv("LERVO_CLI_ENTRY", entry);
  expect(await startRestingOutputPass()).toBe("0");
}, 60_000);
