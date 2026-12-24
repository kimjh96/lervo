import { execFile } from "node:child_process";
import { mkdtemp, open, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  observeStaleGitIndexLock,
  STALE_GIT_INDEX_LOCK_AGE_MS,
  staleGitIndexLock,
  staleGitIndexLockInstruction,
} from "../src/git-index-lock.js";
import {
  gitProcessUsers,
  hostGitLockObservation,
  indexLockInUse,
  linuxMountType,
  lockListedOpen,
  processesHidden,
  windowsGitListed,
  type GitLockObservation,
} from "../src/git-lock-observation.js";

const execute = promisify(execFile);
const roots: string[] = [];
/** Whether this host has `lsof`, without which a lock held open here reads as unknown. */
const lsofRuns = await execute("lsof", ["-v"]).then(
  () => true,
  () => false,
);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repositoryWithLock(bytes: string, ageMs: number) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-index-lock-"));
  roots.push(root);
  await execute("git", ["init", "-q", root]);
  const lock = resolve(root, ".git/index.lock");
  await writeFile(lock, bytes);
  const now = Date.now();
  const modified = new Date(now - ageMs);
  await utimes(lock, modified, modified);
  return { root, now, modified };
}

function observed(inUse: boolean | null, local: boolean | null = true): GitLockObservation {
  return {
    lockInUse: () => Promise.resolve(inUse),
    localStorage: () => Promise.resolve(local),
  };
}

const old = STALE_GIT_INDEX_LOCK_AGE_MS * 2;

describe("stale Git index lock", () => {
  it("tells a checkout Git cannot read from one with no lock", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-index-lock-"));
    roots.push(root);
    await expect(observeStaleGitIndexLock(root)).rejects.toThrow();
    expect(await staleGitIndexLock(root)).toBeNull();
    await execute("git", ["init", "-q", root]);
    expect(await observeStaleGitIndexLock(root)).toBeNull();
  });

  it("names an empty old lock on local storage that no program is using", async () => {
    const age = STALE_GIT_INDEX_LOCK_AGE_MS + 5 * 60_000;
    const { root, now, modified } = await repositoryWithLock("", age);
    const lock = await staleGitIndexLock(root, { now, observation: observed(false) });
    expect(lock).toMatchObject({ path: ".git/index.lock", ageSeconds: Math.floor(age / 1000) });
    // File systems keep whole seconds or finer, so the recorded time is within one second.
    expect(Math.abs(Date.parse(lock!.modifiedAt) - modified.getTime())).toBeLessThan(1000);
    // The owner's step names the exact file; Lervo never removes it.
    const instruction = staleGitIndexLockInstruction(lock!);
    expect(instruction).toContain("no program Lervo can see on this host is using it");
    expect(instruction).toContain("rm .git/index.lock.");
    expect(instruction).toContain("Lervo never deletes it");
  });

  it.each([
    ["a lock with content", "x", old, observed(false)],
    ["a recent lock", "", STALE_GIT_INDEX_LOCK_AGE_MS - 60_000, observed(false)],
    ["a lock dated in the future", "", -60 * 60_000, observed(false)],
    ["a lock in use", "", old, observed(true)],
    ["a use check that cannot answer", "", old, observed(null)],
    ["shared storage", "", old, observed(false, false)],
    ["storage of unknown kind", "", old, observed(false, null)],
  ] as const)("leaves %s to the busy check", async (_case, bytes, age, observation) => {
    const { root, now } = await repositoryWithLock(bytes, age);
    await expect(staleGitIndexLock(root, { now, observation })).resolves.toBeNull();
  });

  it("finds no lock where there is none", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-index-lock-"));
    roots.push(root);
    await execute("git", ["init", "-q", root]);
    await expect(staleGitIndexLock(root, { observation: observed(false) })).resolves.toBeNull();
  });
});

describe("what makes a lock provably abandoned", () => {
  const evidence = { open: false, gitUsers: [501], hidden: false, windowsGit: false, user: 501 };

  it("does not count a running Git process that has the lock closed", () => {
    expect(indexLockInUse({ ...evidence, gitUsers: Array(60).fill(501) })).toBe(false);
    expect(indexLockInUse({ ...evidence, gitUsers: [502], user: 0 })).toBe(false);
  });

  it.each([
    ["a program with the lock open", { open: true, gitUsers: [] }, true],
    ["Git on the Windows side", { windowsGit: true }, true],
    ["another user's Git process", { gitUsers: [501, 0] }, null],
    ["a Git process whose open files gave no answer", { open: null }, null],
    ["an unreadable process list", { gitUsers: null }, null],
    ["hidden processes", { hidden: true }, null],
    ["an unknown mount table", { hidden: null }, null],
    ["an unanswered Windows check", { windowsGit: null }, null],
  ] as const)("does not call a lock abandoned with %s", (_case, change, answer) => {
    expect(indexLockInUse({ ...evidence, ...change })).toBe(answer);
  });

  it("needs no list of open files where no Git process runs", () => {
    expect(indexLockInUse({ ...evidence, open: null, gitUsers: [] })).toBe(false);
  });

  it.each([
    ["a holder", { code: 0, stdout: "p412\nf3\n", stderr: "" }, true],
    ["a holder beside an error", { code: 1, stdout: "p412\nf3\n", stderr: "lsof: x" }, true],
    ["nobody", { code: 1, stdout: "", stderr: "" }, false],
    ["a missing file", { code: 1, stdout: "", stderr: "lsof: status error" }, null],
    ["no lsof on this host", { code: "ENOENT", stdout: "", stderr: "" }, null],
    ["a listing stopped at its time limit", { code: null, stdout: "", stderr: "" }, null],
    ["an empty success", { code: 0, stdout: "", stderr: "" }, null],
  ] as const)("reads %s from the list of open files", (_case, listing, answer) => {
    expect(lockListedOpen(listing)).toBe(answer);
  });

  it("reads who runs Git, whatever its path", () => {
    const listing = "  501 /Library/Developer/usr/bin/git\n    0 git-daemon\n  501 /bin/gitx\n";
    expect(gitProcessUsers(listing)).toEqual([501, 0]);
  });

  it.runIf(lsofRuns)(
    "sees a lock this host has open, and never calls it abandoned",
    async () => {
      const { root, now } = await repositoryWithLock("", old);
      const held = await open(resolve(root, ".git/index.lock"), "r");
      try {
        expect(await hostGitLockObservation.lockInUse(resolve(root, ".git/index.lock"))).toBe(true);
        expect(await staleGitIndexLock(root, { now })).toBeNull();
      } finally {
        await held.close();
      }
    },
    30_000,
  );

  it("reads Windows git.exe from tasklist CSV output", () => {
    expect(windowsGitListed('"git.exe","4120","Console","1","12,345 K"\r\n')).toBe(true);
    expect(windowsGitListed("INFO: No tasks are running which match the specified criteria.")).toBe(
      false,
    );
  });

  it("treats hidden processes as unprovable", () => {
    const proc = (options: string) => `proc /proc proc ${options} 0 0\n`;
    expect(processesHidden(proc("rw,nosuid,hidepid=2"))).toBe(true);
    expect(processesHidden(proc("rw,hidepid=invisible"))).toBe(true);
    expect(processesHidden(proc("rw,hidepid=0"))).toBe(false);
    expect(processesHidden(proc("rw,nosuid"))).toBe(false);
  });

  it("finds the deepest mount of a path, including escaped spaces", () => {
    const mounts = [
      "/dev/sdc / ext4 rw 0 0",
      "C:\\134 /mnt/c 9p rw 0 0",
      "server:/x /home/o/my\\040share nfs4 rw 0 0",
    ].join("\n");
    expect(linuxMountType(mounts, "/home/o/teams/axli/.git")).toBe("ext4");
    expect(linuxMountType(mounts, "/mnt/c/work/.git")).toBe("9p");
    expect(linuxMountType(mounts, "/home/o/my share/repo/.git")).toBe("nfs4");
  });
});
