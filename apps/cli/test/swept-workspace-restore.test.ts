import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  markConversationRetired,
  markConversationRetiring,
} from "../src/conversation-sweep-marks.js";
import { recordHostedLaunch } from "../src/hosted-launch-records.js";
import type { SweptMark } from "../src/swept-mark.js";
import {
  settleSweptMark,
  type SweptRestoreEffects,
  sweptRestoreEffects,
  sweptWorktreePath,
} from "../src/swept-workspace-restore.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const HASH = `sha256:${"0".repeat(64)}`;

const mark = (state: SweptMark["state"], copy: SweptMark["workstreamCopy"] = null): SweptMark => ({
  state,
  at: "2026-12-01T10:00:00.000Z",
  path: "/work/lervo-fix",
  branch: "lervo/fix-the-footer-1a2b3c",
  head: "0123456789abcdef0123456789abcdef01234567",
  workstreamCopy: copy,
});

/** Fake effects whose marks answer in turn; `calls` records each change. */
function fakeEffects(state: {
  marks: (SweptMark | null)[];
  ownerRetired?: boolean;
  branch?: boolean;
  hash?: string | null;
  /** Answers of `hasWorktree`, in turn; false once they run out. */
  worktree?: boolean[];
  addFails?: boolean;
}): SweptRestoreEffects & { calls: string[] } {
  const calls: string[] = [];
  let clock = 0;
  let read = 0;
  return {
    calls,
    mark: async () => state.marks[Math.min(read++, state.marks.length - 1)] ?? null,
    ownerRetired: async () => state.ownerRetired === true,
    branchExists: async () => state.branch !== false,
    hasWorktree: async () => state.worktree?.shift() ?? false,
    addWorktree: async (path, target) => {
      calls.push(`add ${path} ${"branch" in target ? target.branch : `--detach ${target.head}`}`);
      if (state.addFails === true) throw new Error("fatal: already exists");
    },
    contentHash: async () => state.hash ?? null,
    restoreWorkstream: async (from) => {
      calls.push(`copy ${from}`);
    },
    clearMark: async () => {
      calls.push("clear");
    },
    now: () => clock,
    sleep: async (milliseconds) => {
      clock += milliseconds;
    },
  };
}

describe("settleSweptMark", () => {
  it("does nothing for a workspace the sweep never marked", async () => {
    const effects = fakeEffects({ marks: [null] });
    await expect(settleSweptMark("wsp_a", effects)).resolves.toBe("unmarked");
    expect(effects.calls).toEqual([]);
  });

  it("brings a swept worktree back on its branch, with its checked workstream copy", async () => {
    const effects = fakeEffects({
      marks: [mark("retired", { path: "/copies/wsp_a.json", contentHash: HASH })],
      hash: HASH,
    });
    await expect(settleSweptMark("wsp_a", effects)).resolves.toBe("restored");
    expect(effects.calls).toEqual([
      "add /work/lervo-fix lervo/fix-the-footer-1a2b3c",
      "copy /copies/wsp_a.json",
      "clear",
    ]);
  });

  it("brings it back from HEAD when a merge deleted its branch, and skips a changed copy", async () => {
    const effects = fakeEffects({
      marks: [mark("retired", { path: "/copies/wsp_a.json", contentHash: HASH })],
      branch: false,
      hash: `sha256:${"1".repeat(64)}`,
    });
    await expect(settleSweptMark("wsp_a", effects)).resolves.toBe("restored_without_workstream");
    expect(effects.calls).toEqual([
      "add /work/lervo-fix --detach 0123456789abcdef0123456789abcdef01234567",
      "clear",
    ]);
  });

  it("never brings back a workspace the owner removed", async () => {
    const effects = fakeEffects({ marks: [mark("retired")], ownerRetired: true });
    await expect(settleSweptMark("wsp_a", effects)).resolves.toBe("unmarked");
    expect(effects.calls).toEqual([]);
  });

  it("waits out a removal in progress, then restores", async () => {
    const effects = fakeEffects({ marks: [mark("retiring"), mark("retiring"), mark("retired")] });
    await expect(settleSweptMark("wsp_a", effects)).resolves.toBe("restored");
    expect(effects.calls[0]).toBe("add /work/lervo-fix lervo/fix-the-footer-1a2b3c");
  });

  it("takes a worktree another join already brought back as restored, before or after its add", async () => {
    const before = fakeEffects({ marks: [mark("retired")], worktree: [true] });
    await expect(settleSweptMark("wsp_a", before)).resolves.toBe("restored");
    expect(before.calls).toEqual(["clear"]);

    const raced = fakeEffects({
      marks: [mark("retired")],
      worktree: [false, true],
      addFails: true,
    });
    await expect(settleSweptMark("wsp_a", raced)).resolves.toBe("restored");
    expect(raced.calls).toEqual(["add /work/lervo-fix lervo/fix-the-footer-1a2b3c", "clear"]);

    // An add that fails with nothing at the path is a real failure, and the mark stays.
    const failed = fakeEffects({ marks: [mark("retired")], addFails: true });
    await expect(settleSweptMark("wsp_a", failed)).rejects.toThrow("already exists");
    expect(failed.calls).not.toContain("clear");
  });

  it("fails with workspace_retiring when the removal outlasts the wait", async () => {
    const effects = fakeEffects({ marks: [mark("retiring")] });
    await expect(settleSweptMark("wsp_a", effects, 1000)).rejects.toMatchObject({
      code: "workspace_retiring",
      details: { workspaceId: "wsp_a" },
    });
    expect(effects.calls).toEqual([]);
  });
});

describe("sweptRestoreEffects", () => {
  it("finds a worktree under a workspaces home reached through a symlink", async () => {
    const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-swept-link-")));
    roots.push(root);
    const repository = resolve(root, "repo");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repository, ...args], { encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "-b", "main", repository]);
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
    await symlink(root, resolve(root, "home"));
    const linked = resolve(root, "home", "fix");
    const effects = sweptRestoreEffects(
      resolve(root, "hosted-launches.json"),
      "wsp_a",
      repository,
      async () => false,
    );
    await expect(effects.hasWorktree(linked)).resolves.toBe(false);
    git("worktree", "add", "-q", "--detach", resolve(root, "fix"));
    await expect(effects.hasWorktree(linked)).resolves.toBe(true);
  });

  it("restores a removed worktree in a real repository and clears the mark", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-swept-restore-"));
    roots.push(root);
    const repository = resolve(root, "repo");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repository, ...args], { encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "-b", "main", repository]);
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
    git("branch", "lervo/fix-1a2b3c");
    const head = git("rev-parse", "HEAD");
    const worktree = resolve(root, "fix");
    const copy = resolve(root, "copy.json");
    await writeFile(copy, '{"revision":1}\n');
    const contentHash = `sha256:${(await import("node:crypto")).createHash("sha256").update('{"revision":1}\n').digest("hex")}`;

    const records = resolve(root, "hosted-launches.json");
    await recordHostedLaunch(records, {
      schemaVersion: 1,
      workspaceId: "wsp_a",
      sessionId: "lead",
      provider: "claude",
      projectId: "prj_0123456789abcdef",
      branch: "lervo/fix-1a2b3c",
      conversationMode: "native",
      argumentDigest: HASH,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: "2026-12-01T09:00:00.000Z",
    });
    await markConversationRetiring(records, "wsp_a", {
      since: "2026-12-01T10:00:00.000Z",
      at: "2026-12-01T10:01:00.000Z",
      restore: {
        path: worktree,
        branch: "lervo/fix-1a2b3c",
        head,
        workstreamCopy: { path: copy, contentHash },
      },
      stillFree: async () => true,
    });
    await markConversationRetired(records, "wsp_a", "2026-12-01T10:02:00.000Z");

    const effects = sweptRestoreEffects(records, "wsp_a", repository, async () => false);
    await expect(settleSweptMark("wsp_a", effects)).resolves.toBe("restored");
    expect(git("-C", worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("lervo/fix-1a2b3c");
    await expect(
      readFile(resolve(worktree, ".lervo/state/workstreams/current.json"), "utf8"),
    ).resolves.toBe('{"revision":1}\n');
    await expect(effects.mark()).resolves.toBeNull();
  });

  it("answers a reader from the mark's path and adds no worktree", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-swept-read-"));
    roots.push(root);
    const repository = resolve(root, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repository]);
    const records = resolve(root, "hosted-launches.json");
    await recordHostedLaunch(records, {
      schemaVersion: 1,
      workspaceId: "wsp_a",
      sessionId: "lead",
      provider: "claude",
      projectId: "prj_0123456789abcdef",
      branch: "lervo/fix-1a2b3c",
      conversationMode: "native",
      argumentDigest: HASH,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: "2026-12-01T09:00:00.000Z",
    });
    const worktree = resolve(root, "fix");
    await markConversationRetiring(records, "wsp_a", {
      since: "2026-12-01T10:00:00.000Z",
      at: "2026-12-01T10:01:00.000Z",
      restore: {
        path: worktree,
        branch: "lervo/fix-1a2b3c",
        head: "0".repeat(40),
        workstreamCopy: null,
      },
      stillFree: async () => true,
    });
    await markConversationRetired(records, "wsp_a", "2026-12-01T10:02:00.000Z");

    await expect(sweptWorktreePath(records, "wsp_a", {})).resolves.toBe(worktree);
    const listed = execFileSync("git", ["-C", repository, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
    });
    expect(listed).not.toContain(worktree);
    // The mark stays for the next join, and an owner-removed record answers nothing.
    await expect(
      sweptRestoreEffects(records, "wsp_a", repository, async () => false).mark(),
    ).resolves.toMatchObject({ state: "retired" });
    await expect(
      sweptWorktreePath(records, "wsp_a", { retiredAt: "2026-12-01T11:00:00.000Z" }),
    ).resolves.toBeNull();
  });
});
