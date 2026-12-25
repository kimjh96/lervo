import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HOSTED_LAUNCH_RECORD_LIMIT,
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  markHostedWorkspaceRetired,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { readLeftWorktrees } from "../src/hosted-workspace-left-worktrees.js";
import {
  retireHostedWorkspace,
  type WorkspaceRetireEffects,
} from "../src/hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import {
  NestedRepositoryChanges,
  expiredRetiredChanges,
  RETIRED_CHANGES_KEPT,
  RETIRED_CHANGES_PREFIX,
} from "../src/retired-workspace-changes.js";
import { workspacePathFor } from "../src/workspace-start.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** A repository on `main` with one commit and a worktree on a hosted branch. */
async function repository() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lervo-retire-")));
  roots.push(base);
  const root = join(base, "repo");
  const worktree = join(base, "repo-wt", "fix");
  const branch = "lervo/fix-the-build-1a2b3c";
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Test");
  await writeFile(join(root, "README.md"), "hello\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  git(root, "worktree", "add", "-q", "-b", branch, worktree);
  return { root, worktree, branch };
}

describe("the real effects of retiring a workspace", () => {
  it("see a process working in the worktree, and none once it ends", async () => {
    const { worktree } = await repository();
    const effects = hostedWorkspaceRetireEffects();
    expect(await effects.inUse(worktree)).toBe(false);
    const child = spawn("sleep", ["30"], { cwd: worktree, stdio: "ignore" });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await effects.inUse(worktree)).toBe(true);
    } finally {
      child.kill("SIGKILL");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    expect(await effects.inUse(worktree)).toBe(false);
  });

  it("see changes, remove a clean worktree, and delete only a merged branch", async () => {
    const { root, worktree, branch } = await repository();
    const effects = hostedWorkspaceRetireEffects();
    expect(await effects.hasChanges(worktree)).toBe(false);
    await writeFile(join(worktree, "new.txt"), "work\n");
    expect(await effects.hasChanges(worktree)).toBe(true);
    git(worktree, "add", "new.txt");
    git(worktree, "commit", "-q", "-m", "work");
    expect(await effects.hasChanges(worktree)).toBe(false);
    expect(await effects.branchMerged(root, branch)).toBe(false);
    git(root, "merge", "-q", "--ff-only", branch);
    expect(await effects.branchMerged(root, branch)).toBe(true);
    await effects.removeWorktree(root, worktree, false);
    expect(await effects.worktreeOf(root, branch)).toBeNull();
    expect(await effects.branchExists(root, branch)).toBe(true);
    await effects.deleteBranch(root, branch);
    expect(await effects.branchExists(root, branch)).toBe(false);
  });
});

describe("a folder of somebody's own that has a workspace's branch checked out", () => {
  /** The real effects over a repository, with the workspace's records given and none written. */
  function effectsFor(root: string, branch: string): WorkspaceRetireEffects {
    const real = hostedWorkspaceRetireEffects();
    const nothing = async () => {};
    return {
      ...real,
      latestLaunch: async (workspaceId) => ({ workspaceId, projectId: "prj_own", branch }),
      membersOf: async () => [],
      sessionsOf: async () => [],
      repositoryRoot: async () => root,
      markRetired: nothing,
      closing: {
        ...real.closing,
        assertFinished: nothing,
        notOpen: nothing,
        keepWords: nothing,
        leave: nothing,
      },
    };
  }

  it.each([{ finished: true }, { finished: false }])(
    "stays, with its branch, when Lervo's own worktree is gone ($finished)",
    async (options) => {
      const { root, worktree: own, branch } = await repository();
      vi.stubEnv("LERVO_WORKSPACES_HOME", join(root, "..", "workspaces"));
      vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "..", "state"));
      const effects = effectsFor(root, branch);
      const workspaceId = `wsp_${"3".repeat(24)}`;
      expect(await retireHostedWorkspace(workspaceId, effects, options)).toMatchObject({
        worktree: "absent",
        branch: "kept",
        leftWorktrees: [{ workspaceId, path: own }],
      });
      expect(await readFile(join(own, "README.md"), "utf8")).toBe("hello\n");
      expect(git(own, "branch", "--show-current")).toBe(branch);
    },
  );

  it.each([
    ["now", (root: string, branch: string) => workspacePathFor(root, branch)],
    ["before Lervo 0.47.9", (root: string) => join(`${root}-wt`, "fix-the-build-1a2b3c")],
  ])("is not taken for the one Lervo makes %s", async (_when, pathOf) => {
    const { root, worktree: own, branch } = await repository();
    vi.stubEnv("LERVO_WORKSPACES_HOME", join(root, "..", "workspaces"));
    const made = pathOf(root, branch);
    git(root, "worktree", "add", "-q", "--detach", made);
    expect(git(own, "branch", "--show-current")).toBe(branch);
    const { worktreeOf } = hostedWorkspaceRetireEffects();
    expect(await worktreeOf(root, branch)).toBe(made);
    git(root, "worktree", "remove", made);
    expect(await worktreeOf(root, branch)).toBeNull();
  });
});

describe("a worktree made before the workspaces home moved", () => {
  it("is named by the branch it has or by its folder's name, and Lervo's own is not", async () => {
    const { root, worktree: other, branch } = await repository();
    const elsewhere = () => hostedWorkspaceRetireEffects().worktreesElsewhere(root, branch);
    git(root, "worktree", "remove", other);
    vi.stubEnv("LERVO_WORKSPACES_HOME", join(root, "..", "before"));
    const made = workspacePathFor(root, branch);
    git(root, "worktree", "add", "-q", made, branch);
    expect(await elsewhere()).toEqual([]);

    vi.stubEnv("LERVO_WORKSPACES_HOME", join(root, "..", "after"));
    expect(await elsewhere()).toEqual([made]);
    git(made, "switch", "-q", "--detach");
    expect(await elsewhere()).toEqual([made]);

    // Git still lists it, but there is no folder left to name.
    await rm(made, { recursive: true });
    expect(await elsewhere()).toEqual([]);
  });
});

const knowledge = {
  ...process.env,
  GIT_AUTHOR_NAME: "Lervo Knowledge",
  GIT_AUTHOR_EMAIL: "knowledge@lervo.invalid",
  GIT_COMMITTER_NAME: "Lervo Knowledge",
  GIT_COMMITTER_EMAIL: "knowledge@lervo.invalid",
};

/**
 * An upstream and the owner's clone, whose `main` holds a knowledge commit upstream lacks, and a
 * hosted branch from the upstream tip with that commit replayed, as a workspace starts.
 */
async function replayedWorkspace() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lervo-retire-upstream-")));
  roots.push(base);
  const remote = join(base, "remote.git");
  const root = join(base, "repo");
  const worktree = join(base, "repo-wt", "fix");
  const branch = "lervo/fix-the-build-1a2b3c";
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, root], { stdio: "ignore" });
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Test");
  await writeFile(join(root, "README.md"), "hello\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  git(root, "push", "-q", "-u", "origin", "main");
  await writeFile(join(root, "rule.md"), "rule\n");
  git(root, "add", "rule.md");
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "apply a reviewed owner rule"], {
    env: knowledge,
  });
  const rule = git(root, "rev-parse", "HEAD");
  git(root, "worktree", "add", "-q", "-b", branch, worktree, "origin/main");
  execFileSync("git", ["-C", worktree, "cherry-pick", rule], { env: knowledge, stdio: "ignore" });
  return { root, worktree, branch, rule };
}

describe("when retiring may delete a hosted branch", () => {
  it("deletes a branch whose only commits copy knowledge commits the owner's branch holds", async () => {
    const { root, branch } = await replayedWorkspace();
    expect(await hostedWorkspaceRetireEffects().branchMerged(root, branch)).toBe(true);
  });

  it("keeps a branch with a commit made in the workspace, even one Lervo made", async () => {
    const { root, worktree, branch } = await replayedWorkspace();
    await writeFile(join(worktree, "agent-work.md"), "work\n");
    git(worktree, "add", "agent-work.md");
    execFileSync("git", ["-C", worktree, "commit", "-q", "-m", "apply knowledge"], {
      env: knowledge,
    });
    expect(await hostedWorkspaceRetireEffects().branchMerged(root, branch)).toBe(false);
  });

  it("keeps a branch with a merge, whose change no patch shows", async () => {
    const { root, worktree, branch } = await replayedWorkspace();
    // A merge whose second parent adds nothing still carries whatever its tree holds.
    const merge = git(
      worktree,
      "commit-tree",
      "HEAD^{tree}",
      "-p",
      "HEAD",
      "-p",
      "origin/main",
      "-m",
      "merge",
    );
    git(worktree, "reset", "-q", "--hard", merge);
    expect(await hostedWorkspaceRetireEffects().branchMerged(root, branch)).toBe(false);
  });

  it("keep a copy of the changes, then remove the worktree with them", async () => {
    const { root, worktree } = await repository();
    const effects = hostedWorkspaceRetireEffects();
    await writeFile(join(worktree, "README.md"), "changed\n");
    await writeFile(join(worktree, "new.txt"), "untracked\n");
    // Lervo's own state stays out of the copy, ignored as a repository's rules ignore it or not.
    await writeFile(join(worktree, ".git-info-exclude"), "");
    git(worktree, "config", "core.excludesFile", join(worktree, ".git-info-exclude"));
    await writeFile(join(worktree, ".git-info-exclude"), ".lervo/data/\n.git-info-exclude\n");
    await mkdir(join(worktree, ".lervo/data"), { recursive: true });
    await writeFile(join(worktree, ".lervo/data/events.sqlite"), "");
    await mkdir(join(worktree, ".lervo/state"), { recursive: true });
    await writeFile(join(worktree, ".lervo/state/current.json"), "{}\n");
    git(worktree, "add", "README.md");
    const staged = git(worktree, "diff", "--cached", "--name-only");

    // A copy from long ago, which keeping a new one prunes.
    const old = execFileSync(
      "git",
      ["-C", root, "commit-tree", git(root, "rev-parse", "HEAD^{tree}"), "-m", "old"],
      { encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } },
    ).trim();
    git(root, "update-ref", `${RETIRED_CHANGES_PREFIX}wsp_old`, old);

    const kept = await effects.keepChanges(root, worktree, "wsp_a");
    const ref = kept.ref;
    expect(git(root, "for-each-ref", "--format=%(refname)", RETIRED_CHANGES_PREFIX)).toBe(ref);
    expect(git(root, "ls-tree", "-r", "--name-only", ref)).toBe("README.md\nnew.txt");
    expect(ref).toBe(`${RETIRED_CHANGES_PREFIX}wsp_a`);
    // The worktree's own index is untouched.
    expect(git(worktree, "diff", "--cached", "--name-only")).toBe(staged);
    expect(git(root, "show", `${ref}:README.md`)).toBe("changed");
    expect(git(root, "show", `${ref}:new.txt`)).toBe("untracked");
    expect(git(root, "rev-parse", `${ref}^`)).toBe(git(worktree, "rev-parse", "HEAD"));

    await effects.removeWorktree(root, worktree, true);
    expect(git(root, "worktree", "list")).not.toContain("repo-wt");
    // The copy outlives the worktree, and its restore command brings the changes back there.
    execFileSync("sh", ["-c", kept.restore]);
    expect(await readFile(join(worktree, "new.txt"), "utf8")).toBe("untracked\n");
    expect(await readFile(join(worktree, "README.md"), "utf8")).toBe("changed\n");
  });
});

describe("what a workspace's index holds when it is removed with its changes", () => {
  const keep = (root: string, worktree: string) =>
    hostedWorkspaceRetireEffects().keepChanges(root, worktree, "wsp_a");

  it.each([
    ["added by force", ["add", "-f"]],
    ["announced by force", ["add", "-N", "-f"]],
  ])("keeps files Git ignores that were %s, as they are on disk", async (_, add) => {
    const { root, worktree } = await repository();
    await writeFile(join(worktree, ".gitignore"), ".env\nout/\n");
    await mkdir(join(worktree, "out"));
    await writeFile(join(worktree, ".env"), "staged\n");
    await writeFile(join(worktree, "out", " r[1].txt"), "only\n");
    git(worktree, ...add, ".env", "out");
    await writeFile(join(worktree, ".env"), "later\n");

    const { ref } = await keep(root, worktree);
    expect(git(root, "show", `${ref}:.env`)).toBe("later");
    expect(git(root, "show", `${ref}:out/ r[1].txt`)).toBe("only");
  });

  it("keeps staged text the file no longer has as a second parent, and only then", async () => {
    const { root, worktree } = await repository();
    await writeFile(join(worktree, "s.txt"), "staged\n");
    git(worktree, "add", "s.txt");
    const same = await keep(root, worktree);
    expect(git(root, "rev-list", "--parents", "-1", same.ref).split(" ")).toHaveLength(2);

    await writeFile(join(worktree, "s.txt"), "later\n");
    const { ref } = await keep(root, worktree);
    expect(git(root, "show", `${ref}:s.txt`)).toBe("later");
    expect(git(root, "show", `${ref}^2:s.txt`)).toBe("staged");
    expect(git(root, "rev-parse", `${ref}^1`)).toBe(git(worktree, "rev-parse", "HEAD"));
  });

  it("keeps the other staged text when a path is in conflict", async () => {
    const { root, worktree } = await repository();
    await writeFile(join(worktree, "README.md"), "stashed\n");
    git(worktree, "stash", "push", "-q");
    await writeFile(join(worktree, "README.md"), "committed\n");
    git(worktree, "commit", "-q", "-am", "other");
    expect(() => git(worktree, "stash", "pop", "-q")).toThrow();
    await writeFile(join(worktree, "s.txt"), "staged\n");
    git(worktree, "add", "s.txt");
    await writeFile(join(worktree, "s.txt"), "later\n");
    const before = git(worktree, "ls-files", "--stage");

    const { ref } = await keep(root, worktree);
    expect(git(root, "show", `${ref}:README.md`)).toContain("<<<<<<<");
    expect(git(root, "show", `${ref}^2:s.txt`)).toBe("staged");
    expect(git(root, "show", `${ref}^2:README.md`)).toBe("committed");
    expect(git(worktree, "ls-files", "--stage")).toBe(before);
  });
});

describe("a large workspace removed with its changes", () => {
  it("keeps a copy when the repository's tree lists past a megabyte", async () => {
    const { root, worktree } = await repository();
    // 3,000 files with long paths list to about 1.2 MB, past a single call's default buffer.
    const directory = join(worktree, "d".repeat(200), "e".repeat(150));
    await mkdir(directory, { recursive: true });
    await Promise.all(
      Array.from({ length: 3000 }, (_, index) =>
        writeFile(join(directory, `${String(index).padStart(4, "0")}.txt`), `${index}\n`),
      ),
    );
    git(worktree, "add", ".");
    git(worktree, "commit", "-q", "-m", "many files");
    await writeFile(join(worktree, "new.txt"), "untracked\n");

    const kept = await hostedWorkspaceRetireEffects().keepChanges(root, worktree, "wsp_large");
    expect(git(root, "show", `${kept.ref}:new.txt`)).toBe("untracked");
    expect(git(root, "rev-parse", `${kept.ref}^`)).toBe(git(worktree, "rev-parse", "HEAD"));
  });
});

describe("nested repositories in a workspace removed with its changes", () => {
  it("refuse an embedded repository, whose objects a copy cannot hold", async () => {
    const { root, worktree } = await repository();
    const nested = join(worktree, "vendor/lib");
    execFileSync("git", ["init", "-q", "-b", "main", nested]);
    await writeFile(join(nested, "a.txt"), "unpushed\n");
    git(nested, "add", ".");
    git(
      nested,
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=T",
      "commit",
      "-q",
      "-m",
      "x",
    );
    const effects = hostedWorkspaceRetireEffects();
    const refused = await effects.keepChanges(root, worktree, "wsp_a").catch((error) => error);
    expect(refused).toBeInstanceOf(NestedRepositoryChanges);
    expect((refused as NestedRepositoryChanges).paths).toEqual(["vendor/lib"]);
    expect(git(root, "for-each-ref", RETIRED_CHANGES_PREFIX)).toBe("");
  });

  it("refuse a submodule with uncommitted changes, and keep one that is clean", async () => {
    const { root, worktree } = await repository();
    const library = join(root, "..", "library");
    execFileSync("git", ["init", "-q", "-b", "main", library]);
    await writeFile(join(library, "a.txt"), "one\n");
    git(library, "add", ".");
    git(
      library,
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=T",
      "commit",
      "-q",
      "-m",
      "x",
    );
    const file = ["-c", "protocol.file.allow=always"];
    git(worktree, ...file, "submodule", "add", "-q", library, "lib");
    git(worktree, "commit", "-q", "-m", "add lib");
    const effects = hostedWorkspaceRetireEffects();
    await writeFile(join(worktree, "note.txt"), "mine\n");
    await expect(effects.keepChanges(root, worktree, "wsp_clean")).resolves.toMatchObject({
      ref: `${RETIRED_CHANGES_PREFIX}wsp_clean`,
    });
    await writeFile(join(worktree, "lib/a.txt"), "edited\n");
    const refused = await effects.keepChanges(root, worktree, "wsp_a").catch((error) => error);
    expect((refused as NestedRepositoryChanges).paths).toEqual(["lib"]);
  });
});

describe("the copies retiring keeps", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = new Date("2026-11-27T12:00:00Z");

  it("drop any older than 14 days and all but the newest kept", () => {
    const copies = Array.from({ length: RETIRED_CHANGES_KEPT + 2 }, (_, rank) => ({
      ref: `${RETIRED_CHANGES_PREFIX}wsp_${rank}`,
      committedAtMs: now.getTime() - rank * 60_000,
    }));
    expect(expiredRetiredChanges(copies, now)).toEqual([
      `${RETIRED_CHANGES_PREFIX}wsp_${RETIRED_CHANGES_KEPT}`,
      `${RETIRED_CHANGES_PREFIX}wsp_${RETIRED_CHANGES_KEPT + 1}`,
    ]);
    expect(
      expiredRetiredChanges(
        [
          { ref: "a", committedAtMs: now.getTime() - 13 * day },
          { ref: "b", committedAtMs: now.getTime() - 15 * day },
        ],
        now,
      ),
    ).toEqual(["b"]);
  });

  it("never drop the copy just written, even when the clock or the order says so", () => {
    const copies = Array.from({ length: RETIRED_CHANGES_KEPT + 1 }, (_, rank) => ({
      ref: `${RETIRED_CHANGES_PREFIX}wsp_${rank}`,
      committedAtMs: now.getTime() - 15 * day * (rank === RETIRED_CHANGES_KEPT ? 1 : 0),
    }));
    const written = `${RETIRED_CHANGES_PREFIX}wsp_${RETIRED_CHANGES_KEPT}`;
    expect(expiredRetiredChanges(copies, now, written)).toEqual([
      `${RETIRED_CHANGES_PREFIX}wsp_${RETIRED_CHANGES_KEPT - 1}`,
    ]);
  });
});

describe("the folders left for a conversation and its member, read from Git and the records", () => {
  const conversation = `wsp_${"a".repeat(24)}`;
  const member = `wsp_${"b".repeat(24)}`;
  const memberBranch = "lervo/machining-fix-2b3c4d";
  const record = (workspaceId: string, branch: string, room?: string): HostedLaunchRecord => ({
    schemaVersion: 1,
    workspaceId,
    sessionId: `session-${workspaceId}`,
    provider: "claude",
    projectId: "prj_own",
    branch,
    conversationMode: "native",
    argumentDigest: `sha256:${"a".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: "2026-12-22T12:00:00.000Z",
    ...(room === undefined ? {} : { room }),
  });

  /** Both folders stand where Lervo makes none, and the records name both. */
  async function leftBoth() {
    const { root, worktree, branch } = await repository();
    const memberWorktree = join(root, "..", "repo-wt", "member");
    git(root, "worktree", "add", "-q", "-b", memberBranch, memberWorktree);
    vi.stubEnv("LERVO_WORKSPACES_HOME", join(root, "..", "workspaces"));
    vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "..", "state"));
    await mkdir(join(root, "..", "state"), { mode: 0o700 });
    const records = hostedLaunchRecordsPath();
    await recordHostedLaunch(records, record(member, memberBranch, conversation));
    await recordHostedLaunch(records, record(conversation, branch));
    const effects = { ...hostedWorkspaceRetireEffects(), repositoryRoot: async () => root };
    const paths = [
      { workspaceId: member, path: memberWorktree },
      { workspaceId: conversation, path: worktree },
    ];
    return { root, branch, records, effects, paths };
  }

  it("are both named, and one whose folder is gone is not", async () => {
    const { effects, paths } = await leftBoth();
    expect((await readLeftWorktrees(conversation, effects)).leftWorktrees).toEqual(paths);
    await rm(paths[0]!.path, { recursive: true });
    expect((await readLeftWorktrees(conversation, effects)).leftWorktrees).toEqual([paths[1]]);
  });

  it.each([
    ["Git cannot read the repository", (root: string) => rm(join(root, ".git", "HEAD"))],
    ["the repository moved", (root: string) => rename(root, `${root}-moved`)],
  ])("are unknown, and nothing reads as gone, when %s", async (_when, damage) => {
    const { root, branch, effects } = await leftBoth();
    await damage(root);
    const unreadable = { code: "worktrees_unreadable" };
    await expect(readLeftWorktrees(conversation, effects)).rejects.toMatchObject(unreadable);
    await expect(effects.worktreeOf(root, branch)).rejects.toMatchObject(unreadable);
    await expect(effects.branchCheckedOut(root, branch)).rejects.toMatchObject(unreadable);
  });

  // Root reads every folder, whatever its mode.
  it.skipIf(process.getuid?.() === 0)("are unknown when their folder cannot be read", async () => {
    const { root, effects } = await leftBoth();
    const parent = join(root, "..", "repo-wt");
    await chmod(parent, 0o000);
    try {
      await expect(readLeftWorktrees(conversation, effects)).rejects.toMatchObject({
        code: "worktrees_unreadable",
      });
    } finally {
      await chmod(parent, 0o700);
    }
  });

  it("are not all known once the records did not read as a whole", async () => {
    const { records, effects, paths } = await leftBoth();
    const text = await readFile(records, "utf8");
    await writeFile(records, text.slice(0, text.lastIndexOf("]")));
    const unknown = {
      code: "workspace_members_unknown",
      details: { workspaceId: conversation, leftWorktrees: paths },
    };
    await expect(readLeftWorktrees(conversation, effects)).rejects.toMatchObject(unknown);
    await recordHostedLaunch(records, record("wsp_after", "lervo/after"));
    await expect(readLeftWorktrees(conversation, effects)).rejects.toMatchObject(unknown);
  });

  it("are not all known once the bound dropped the member's record", async () => {
    const { records, effects, paths } = await leftBoth();
    const at = "2026-12-22T12:01:00.000Z";
    await markHostedWorkspaceRetired(records, member, at);
    await markHostedWorkspaceRetired(records, conversation, at);
    const file = JSON.parse(await readFile(records, "utf8")) as { records: HostedLaunchRecord[] };
    const others = Array.from({ length: HOSTED_LAUNCH_RECORD_LIMIT - 2 }, (_value, index) =>
      record(`wsp_other${index}`, `lervo/other-${index}`),
    );
    await writeFile(records, JSON.stringify({ ...file, records: [...file.records, ...others] }));
    expect((await readLeftWorktrees(conversation, effects)).leftWorktrees).toEqual(paths);

    await recordHostedLaunch(records, record("wsp_one_more", "lervo/one-more"));
    await expect(readLeftWorktrees(conversation, effects)).rejects.toMatchObject({
      code: "workspace_members_unknown",
      details: { workspaceId: conversation, leftWorktrees: [paths[1]] },
    });

    await recordHostedLaunch(records, record("wsp_two_more", "lervo/two-more"));
    await expect(readLeftWorktrees(conversation, effects)).rejects.toMatchObject({
      code: "workspace_not_found",
    });
  });
});
