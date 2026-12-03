import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conversationClosingEffects } from "../src/conversation-closing.js";
import {
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "../src/conversation-cleanup-report.js";
import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";

const carrying = vi.hoisted(() => ({ fails: false }));
vi.mock("../src/conversation-worktree-lervo-files.js", async (original) => {
  const actual = await original<typeof import("../src/conversation-worktree-lervo-files.js")>();
  return {
    ...actual,
    carryLervoFiles: (...arguments_: Parameters<typeof actual.carryLervoFiles>) => {
      if (carrying.fails) return Promise.reject(new actual.LervoFilesNotCarried(false));
      return actual.carryLervoFiles(...arguments_);
    },
  };
});

const WORKSPACE = `wsp_${"7".repeat(24)}`;
const launch = { workspaceId: WORKSPACE, projectId: "prj_closing" } as HostedLaunchRecord;
let base = "";
let root = "";
let worktree = "";
let environment: NodeJS.ProcessEnv = {};

const git = (cwd: string, ...arguments_: string[]) =>
  execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...arguments_],
    { encoding: "utf8" },
  ).trim();

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  carrying.fails = false;
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-closing-")));
  root = resolve(base, "repo");
  worktree = resolve(base, "wt");
  environment = { LERVO_USER_STATE_DIRECTORY: resolve(base, "state") };
  git(base, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  git(root, "worktree", "add", "-q", "-b", "lervo/closing-abcdef", worktree);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Two commits only the worktree's reflog reaches. */
function dropped(): string[] {
  const commits = ["one", "two"].map((name) => {
    git(worktree, "commit", "-q", "--allow-empty", "-m", name);
    return git(worktree, "rev-parse", "HEAD");
  });
  git(worktree, "reset", "-q", "--hard", "main");
  return commits;
}

const closing = (carry: string[] = [], commits: string[] = []) =>
  conversationClosingEffects(environment).closing(launch, {
    root,
    title: "Closing",
    worktree,
    carry,
    commits,
  });

const refs = () => git(root, "for-each-ref", "--format=%(refname)", "refs/lervo/closed/");

describe("recording a worktree as its conversation closes (ADR-0703)", () => {
  it("takes the record back when Lervo's files neither move out nor all come back", async () => {
    carrying.fails = true;
    await mkdir(resolve(worktree, ".lervo/state"), { recursive: true });
    await expect(closing([".lervo/state"], dropped())).rejects.toMatchObject({
      code: "lervo_files_not_carried",
      details: { kept: expect.stringContaining(closedWorktreeFilesDirectory(environment)) },
    });
    const reading = await readConversationCleanupReport(conversationCleanupReportPath(environment));
    expect(reading.status === "read" && reading.report.removed).toEqual([]);
    expect(refs()).toBe("");
  });

  it("drops the reflog refs an earlier close of the same worktree kept beyond this one's", async () => {
    const [first, second] = dropped();
    await closing([], [first!, second!]);
    expect(refs().split("\n")).toHaveLength(3);
    await closing([], [first!]);
    const kept = refs().split("\n");
    expect(kept).toHaveLength(2);
    expect(kept.some((ref) => ref.endsWith("-reflog-2"))).toBe(false);
  });

  it("deletes carried files of a record past its days only from where a close puts them", async () => {
    const outside = resolve(base, "elsewhere");
    await mkdir(outside, { recursive: true });
    const inside = resolve(closedWorktreeFilesDirectory(environment), WORKSPACE, "f".repeat(16));
    await mkdir(inside, { recursive: true });
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    const entry = (path: string, lervoFiles: string) => ({
      repositoryRoot: root,
      path,
      branch: null,
      head: git(root, "rev-parse", "HEAD"),
      headRef: `refs/lervo/closed/${WORKSPACE}/${path.length}`,
      lervoFiles,
    });
    const report = {
      schemaVersion: 1,
      acknowledgedAt: null,
      removed: [
        {
          workspaceId: WORKSPACE,
          projectId: "prj_closing",
          title: "Old",
          removedAt: old,
          worktrees: [entry("/gone/a", outside), entry("/gone/bb", inside)],
          restore: [],
        },
      ],
      kept: [],
    };
    const path = conversationCleanupReportPath(environment);
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify(report), { mode: 0o600 });
    await closing();
    expect(await exists(outside)).toBe(true);
    expect(await exists(inside)).toBe(false);
  });
});
