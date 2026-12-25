import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conversationClosingEffects } from "../src/conversation-closing.js";
import {
  acknowledgeConversationCleanup,
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  readConversationCleanupReport,
  REMOVED_RETENTION_MS,
} from "../src/conversation-cleanup-report.js";
import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";

const carrying = vi.hoisted(() => ({ fails: false }));
vi.mock("../src/conversation-worktree-carry.js", async (original) => {
  const actual = await original<typeof import("../src/conversation-worktree-carry.js")>();
  return {
    ...actual,
    carryFiles: async (...arguments_: Parameters<typeof actual.carryFiles>) => {
      const carried = await actual.carryFiles(...arguments_);
      // Everything moved, and nothing went back.
      if (carrying.fails) throw new actual.FilesNotCarried(false);
      return carried;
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

/** Leaves the worktree as it was: a close that died before it removed it. */
const died = async () => undefined;
const REFUSED = new Error("Git refused");
const refused = () => Promise.reject(REFUSED);
const removes = async () => void git(root, "worktree", "remove", worktree);

const closing = (carry: string[] = [], commits: string[] = [], remove = died, insidePlace?: true) =>
  conversationClosingEffects(environment).closing(
    launch,
    {
      root,
      title: "Closing",
      worktree,
      carry,
      commits,
      ...(insidePlace === undefined ? {} : { insidePlace }),
    },
    remove,
  );

const report = async () => {
  const reading = await readConversationCleanupReport(conversationCleanupReportPath(environment));
  if (reading.status !== "read") throw new Error(reading.status);
  return reading.report;
};

/** The only copy of a file Git ignores, and what every place that may hold it says. */
const ignored = (text = "only") => writeFile(resolve(worktree, ".env"), text);
const inWorktree = () => readFile(resolve(worktree, ".env"), "utf8").catch(() => null);
const inDirectory = (directory: string) => readFile(resolve(directory, ".env"), "utf8");

const refs = () => git(root, "for-each-ref", "--format=%(refname)", "refs/lervo/closed/");

describe("recording a worktree as its conversation closes (ADR-0703)", () => {
  it("takes the record back, and names the files, when they neither move out nor come back", async () => {
    carrying.fails = true;
    await ignored();
    await expect(closing([".env"], dropped())).rejects.toMatchObject({
      code: "worktree_files_not_carried",
      details: { kept: expect.stringContaining(closedWorktreeFilesDirectory(environment)) },
    });
    const { removed, leftFiles } = await report();
    expect(removed).toEqual([]);
    expect(refs()).toBe("");
    expect(leftFiles).toMatchObject([{ workspaceId: WORKSPACE, path: worktree }]);
    expect(await inDirectory(leftFiles![0]!.directories[0]!)).toBe("only");
  });

  it("puts back what it moved when a later file does not move", async () => {
    await ignored();
    await expect(closing([".env", "gone"])).rejects.toMatchObject({
      code: "worktree_files_not_carried",
      details: expect.not.objectContaining({ kept: expect.anything() }),
    });
    expect(await inWorktree()).toBe("only");
    expect(await report()).toMatchObject({ removed: [] });
    expect((await report()).leftFiles).toBeUndefined();
    expect(await exists(resolve(closedWorktreeFilesDirectory(environment), WORKSPACE))).toBe(false);
  });

  it.each([
    ["is undone", ["cache"]],
    ["cannot move its files", ["cache", "gone"]],
  ])("keeps what a close that died carried when the next close %s", async (_, carry) => {
    await ignored();
    await closing([".env"]);
    await mkdir(resolve(worktree, "cache"));
    await writeFile(resolve(worktree, "cache/x"), "x");
    await closing(carry, [], refused).catch(() => undefined);
    expect(await exists(resolve(worktree, "cache/x"))).toBe(true);
    const { removed, leftFiles } = await report();
    expect(removed).toEqual([]);
    expect(leftFiles![0]!.directories).toHaveLength(1);
    expect(await inDirectory(leftFiles![0]!.directories[0]!)).toBe("only");
  });

  it("writes over neither copy when the worktree has the file again", async () => {
    await ignored("first");
    const again = () => ignored("second").then(refused);
    await expect(closing([".env"], [], again)).rejects.toMatchObject({
      code: "worktree_files_not_carried",
    });
    expect(await inWorktree()).toBe("second");
    const [left] = (await report()).leftFiles!;
    expect(await inDirectory(left!.directories[0]!)).toBe("first");

    await closing([".env"]);
    const { removed, leftFiles } = await report();
    expect(leftFiles).toEqual([]);
    const [closed] = removed[0]!.worktrees;
    expect(closed!.earlierFiles).toEqual(left!.directories);
    expect(await inDirectory(closed!.earlierFiles![0]!)).toBe("first");
    expect(await inDirectory(closed!.lervoFiles!)).toBe("second");
    git(root, "worktree", "remove", worktree);
    execFileSync("sh", ["-c", removed[0]!.restore[0]!], { stdio: "ignore" });
    expect(await inWorktree()).toBe("second");
  });

  it("keeps what a close that died carried while the worktree stands, past the record's days", async () => {
    await ignored();
    await closing([".env"]);
    const [left] = (await report()).removed[0]!.worktrees;
    const other = resolve(base, "other");
    git(root, "worktree", "add", "-q", "-b", "lervo/other-abcdef", other);
    const past = Date.now() + REMOVED_RETENTION_MS + 60_000;
    vi.useFakeTimers({ toFake: ["Date"], now: past });
    try {
      await conversationClosingEffects(environment).closing(
        { ...launch, workspaceId: `wsp_${"8".repeat(24)}` },
        { root, title: "Other", worktree: other, carry: [], commits: [] },
        died,
      );
      const { removed, leftFiles } = await report();
      expect(removed.map(({ title }) => title)).toEqual(["Other"]);
      expect(leftFiles).toMatchObject([
        { workspaceId: WORKSPACE, path: worktree, directories: [left!.lervoFiles] },
      ]);
      expect(await inDirectory(left!.lervoFiles!)).toBe("only");

      // The worktree's own next close takes them over.
      await closing();
      const taken = (await report()).removed.at(-1)!.worktrees[0]!;
      expect(taken.earlierFiles).toEqual([left!.lervoFiles]);
    } finally {
      vi.useRealTimers();
    }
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

  it("closes a worktree once when two closes begin together, and keeps what brings it back", async () => {
    await ignored();
    const commits = dropped();
    const closes = await Promise.all([
      closing([".env"], commits, removes),
      closing([".env"], commits, removes),
    ]);
    expect(closes.toSorted()).toEqual(["gone", "removed"]);
    const { removed, leftFiles } = await report();
    expect(leftFiles).toBeUndefined();
    expect(removed.flatMap(({ worktrees }) => worktrees)).toHaveLength(1);
    expect(refs().split("\n")).toHaveLength(3);
    execFileSync("sh", ["-c", removed[0]!.restore[0]!], { stdio: "ignore" });
    expect(await inWorktree()).toBe("only");
  });

  it.each([
    ["on its branch", false],
    ["on its commit", true],
  ])("brings back %s a worktree whose close died as Git removed it", async (_, detached) => {
    if (detached) git(worktree, "checkout", "-q", "--detach");
    git(worktree, "commit", "-q", "--allow-empty", "-m", "its own");
    const head = git(worktree, "rev-parse", "HEAD");
    await ignored();
    // The folder went, and Git still lists the worktree.
    await closing([".env"], [], async () => void (await rm(worktree, { recursive: true })));
    expect(git(root, "worktree", "list", "--porcelain")).toContain(`worktree ${worktree}\n`);
    execFileSync("sh", ["-c", (await report()).removed[0]!.restore[0]!], { stdio: "ignore" });
    expect(git(worktree, "rev-parse", "HEAD")).toBe(head);
    expect(git(worktree, "branch", "--show-current")).toBe(detached ? "" : "lervo/closing-abcdef");
    expect(git(worktree, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(await inWorktree()).toBe("only");
  });

  it.each([
    ["clean", null],
    ["holding a file again", "again"],
  ])("does not bring one back over a worktree that stands, %s", async (_, text) => {
    await ignored();
    await closing([".env"]);
    if (text !== null) await ignored(text);
    const { restore } = (await report()).removed[0]!;
    expect(() => execFileSync("sh", ["-c", restore[0]!], { stdio: "ignore" })).toThrow();
    expect(git(worktree, "branch", "--show-current")).toBe("lervo/closing-abcdef");
    expect(await inWorktree()).toBe(text);
  });

  it("keeps what an ended close holds when another worktree at its path closes", async () => {
    await ignored("first");
    const commits = dropped();
    expect(await closing([".env"], commits, removes)).toBe("removed");
    const first = (await report()).removed[0]!;
    git(root, "worktree", "add", "-q", "--detach", worktree);
    await ignored("second");
    // Neither one that stays nor one that goes takes anything of the first.
    expect(await closing([".env"], [], refused)).toEqual({ refusal: REFUSED });
    expect(await inWorktree()).toBe("second");
    expect((await report()).removed).toEqual([first]);
    expect(await closing([".env"], [], removes)).toBe("removed");

    const { removed } = await report();
    expect(removed).toHaveLength(2);
    expect(removed[0]).toEqual(first);
    expect(removed[1]!.worktrees[0]!.earlierFiles).toBeUndefined();
    expect(refs().split("\n")).toHaveLength(4);
    execFileSync("sh", ["-c", first.restore[0]!], { stdio: "ignore" });
    expect(await inWorktree()).toBe("first");
    expect(git(worktree, "branch", "--show-current")).toBe("lervo/closing-abcdef");
  });

  it("keeps the record when Git let go of the worktree and could not delete all of it", async () => {
    await ignored();
    const half = async () => {
      await removes();
      await mkdir(worktree);
      throw REFUSED;
    };
    expect(await closing([".env"], [], half)).toEqual({ refusal: REFUSED });
    const { removed, leftFiles } = await report();
    expect(leftFiles).toBeUndefined();
    expect(await inDirectory(removed[0]!.worktrees[0]!.lervoFiles!)).toBe("only");
    expect(refs()).not.toBe("");
    // What stands there now is no worktree, so another close leaves it, and the record.
    expect(await closing([], [], removes)).toMatchObject({
      refusal: { code: "worktree_unregistered" },
    });
    expect((await report()).removed).toEqual(removed);
  });

  it("deletes carried files of a record past its days only from where a close puts them", async () => {
    const outside = resolve(base, "elsewhere");
    await mkdir(outside, { recursive: true });
    const inside = resolve(closedWorktreeFilesDirectory(environment), WORKSPACE, "f".repeat(16));
    const earlier = `${inside}-earlier`;
    for (const directory of [inside, earlier]) await mkdir(directory, { recursive: true });
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    const entry = (path: string, lervoFiles: string) => ({
      repositoryRoot: root,
      path,
      branch: null,
      head: git(root, "rev-parse", "HEAD"),
      headRef: `refs/lervo/closed/${WORKSPACE}/${path.length}`,
      lervoFiles,
    });
    const past = {
      schemaVersion: 1,
      acknowledgedAt: null,
      removed: [
        {
          workspaceId: WORKSPACE,
          projectId: "prj_closing",
          title: "Old",
          removedAt: old,
          worktrees: [
            entry("/gone/a", outside),
            { ...entry("/gone/bb", inside), earlierFiles: [earlier] },
          ],
          restore: [],
        },
      ],
      kept: [],
    };
    const path = conversationCleanupReportPath(environment);
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify(past), { mode: 0o600 });
    await closing();
    expect(await exists(outside)).toBe(true);
    expect(await exists(inside)).toBe(false);
    expect(await exists(earlier)).toBe(false);
  });

  it("keeps worktrees closed inside a place apart from its conversation, by day and until seen", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T09:00:00Z") });
    try {
      const place = worktree;
      const closeInside = async (name: string) => {
        worktree = resolve(base, name);
        git(root, "worktree", "add", "-q", "--detach", worktree);
        await closing([], [], died, true);
      };
      const entries = async () =>
        (await report()).removed.map(({ insidePlace, worktrees }) => [
          insidePlace,
          worktrees.length,
        ]);
      await closeInside("one");
      await closeInside("two");
      expect(await entries()).toEqual([[true, 2]]);
      await acknowledgeConversationCleanup(conversationCleanupReportPath(environment));
      vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
      await closeInside("three");
      expect(await entries()).toEqual([
        [true, 2],
        [true, 1],
      ]);
      vi.setSystemTime(new Date("2026-12-02T10:00:00Z"));
      await closeInside("four");
      worktree = place;
      await closing();
      expect(await entries()).toEqual([
        [true, 2],
        [true, 1],
        [true, 1],
        [undefined, 1],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
