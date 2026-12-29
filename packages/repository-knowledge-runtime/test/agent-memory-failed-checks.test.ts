import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { AGENT_MEMORY_LIST_LIMIT, type CheckRun } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { failedChecksUnread, keepFailedChecks } from "../src/agent-memory-failed-checks.js";
import { recordWorkMemory, type WorkMemoryChange } from "../src/agent-memory-from-work.js";
import {
  keepPushedHeads,
  listPushedHeads,
  PUSHED_HEADS,
} from "../src/agent-memory-pushed-heads.js";
import { CheckForgeError, type CheckForge } from "../src/check-forge.js";

vi.mock("../src/agent-memory-from-work.js", () => ({ recordWorkMemory: vi.fn() }));
const record = vi.mocked(recordWorkMemory);
const written = () =>
  record.mock.calls.map(
    ([, change]) => change as Extract<WorkMemoryChange, { kind: "check_failed" }>,
  );

const execute = promisify(execFile);
const roots: string[] = [];
beforeEach(() => {
  record.mockReset();
  record.mockResolvedValue(null);
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agent = { agentId: `agt_${"a".repeat(24)}`, workspaceId: `wsp_${"b".repeat(24)}` };
const ref = "refs/heads/haru/work";
const start = Date.parse("2026-12-22T10:00:00.000Z");
const minutes = (count: number) => new Date(start + count * 60_000);

/** A repository on main with one commit, and a branch checked out from it. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-failed-checks-"));
  roots.push(root);
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout.trim();
  const commit = async (...files: string[]) => {
    for (const file of files) {
      await mkdir(dirname(resolve(root, file)), { recursive: true });
      await writeFile(resolve(root, file), `${Math.random()}\n`);
    }
    await git("add", "--", ...files);
    await git("commit", "-q", "-m", files.join(" "));
    return git("rev-parse", "HEAD");
  };
  await git("init", "-q", "-b", "main");
  await commit("base.ts", "src/outside.ts");
  await git("checkout", "-q", "-b", "work");
  return { root, git, commit };
}

const failed: CheckRun = {
  id: "1",
  group: "g",
  check: "Test",
  name: "Test",
  report: false,
  outcome: "failed",
  startedAt: minutes(1).toISOString(),
  completedAt: minutes(5).toISOString(),
};
const forgeOf = (runs: readonly CheckRun[], reason: CheckForge["reason"] = async () => "broke") => {
  const checks = vi.fn(async () => [...runs]);
  return { checks, reason } satisfies CheckForge;
};
const step = (root: string, forge: CheckForge, now: Date, clock = () => 0) =>
  keepFailedChecks({
    root,
    store: {} as KnowledgeStoreStorage,
    forge,
    checkEvidence: async () => ({ verdict: "verified" }),
    now,
    clock,
  });
const push = (root: string, commits: readonly string[], at = 0) =>
  keepPushedHeads(root, {
    agent,
    heads: commits.map((commit) => ({ commit, ref })),
    at: minutes(at),
  });

describe("keeping the failed checks of a pushed commit (ADR-0896)", () => {
  it("waits for the push to settle, then keeps the lesson on the files the next push fixed", async () => {
    const { root, commit } = await repository();
    const first = await commit("src/a.ts", "src/b.ts");
    const forge = forgeOf([failed]);
    await push(root, [first]);
    // The newest push of its branch, not merged: its checks may still be answered by another push.
    expect(await step(root, forge, minutes(60))).toEqual({
      kept: 0,
      givenUp: 0,
      withoutForge: 0,
      unread: null,
    });
    await push(root, [await commit("src/a.ts")], 61);
    expect(forge.checks).not.toHaveBeenCalled();
    expect((await step(root, forge, minutes(65))).kept).toBe(1);
    expect(forge.checks).toHaveBeenCalledExactlyOnceWith(first);
    expect(written()).toEqual([
      {
        kind: "check_failed",
        agent,
        commit: first,
        lesson: {
          subject: expect.stringMatching(/^failed-check\//u) as string,
          text: expect.stringContaining("broke") as string,
        },
        paths: ["src/a.ts"],
      },
    ]);
    expect((await listPushedHeads(root, minutes(65))).heads).toHaveLength(1);
  });

  it("leaves a replaced head ten minutes for its checks to start", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const forge = forgeOf([failed]);
    await step(root, forge, minutes(9));
    expect(forge.checks).not.toHaveBeenCalled();
    await step(root, forge, minutes(10));
    expect(forge.checks).toHaveBeenCalledOnce();
  });

  it.each(["--no-ff", "--squash"])("names the change's files for a head merged %s", async (how) => {
    const { root, git, commit } = await repository();
    await commit("src/a.ts");
    const head = await commit("src/b.ts");
    await git("checkout", "-q", "main");
    await commit("main-only.ts");
    await git("merge", "-q", how, "work", ...(how === "--no-ff" ? ["-m", "merge"] : []));
    if (how === "--squash") await git("commit", "-q", "-m", "squash");
    await commit("later.ts");
    await push(root, [head]);
    // A squash leaves the head outside main, so it is read once a day has passed.
    await step(root, forgeOf([failed]), minutes(how === "--squash" ? 1_440 : 10));
    expect(written().map(({ paths }) => paths)).toEqual([["src/a.ts", "src/b.ts"]]);
  });

  it("names the change's file the reason points at beside what fixed it, not a tool the log names", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("src/a.ts"), await commit("src/fix.ts")]);
    await step(
      root,
      forgeOf([failed], async () => "$ node src/outside.ts\nsrc/a.ts:3 is wrong"),
      minutes(10),
    );
    expect(written()[0]!.paths).toEqual(["src/a.ts", "src/fix.ts"]);
  });

  it.each([
    ["the whole change when the next push left it alone", "broke", ["src/a.ts", "src/b.ts"]],
    ["the file the reason names in the fix", "docs/unrelated.md:3 is wrong", ["docs/unrelated.md"]],
    ["the change when it names a file neither touched", "src/outside.ts", ["src/a.ts", "src/b.ts"]],
    [
      "the change and the file outside it where the check failed (ADR-1074)",
      "src/outside.ts:3",
      ["src/a.ts", "src/b.ts", "src/outside.ts"],
    ],
  ])("names %s", async (_what, reason, paths) => {
    const { root, commit } = await repository();
    await push(root, [await commit("src/a.ts", "src/b.ts"), await commit("docs/unrelated.md")]);
    const forge = forgeOf([failed], async () => reason);
    await step(root, forge, minutes(10));
    expect(written()[0]!.paths).toEqual(paths);
  });

  it("leaves out what a wide fix touched only when the reason names a file", async () => {
    const { root, commit } = await repository();
    const wide = Array.from({ length: AGENT_MEMORY_LIST_LIMIT }, (_, index) => `src/f${index}.ts`);
    await push(root, [await commit("src/a.ts", "src/f0.ts"), await commit(...wide, "src/f.ts")]);
    await step(
      root,
      forgeOf([failed], async () => "src/a.ts:3 broke"),
      minutes(20),
    );
    expect(written().map(({ paths }) => paths)).toEqual([["src/a.ts"]]);
    record.mockClear();
    const other = await repository();
    await push(other.root, [
      await other.commit("src/a.ts", "src/f0.ts"),
      await other.commit(...wide, "src/f.ts"),
    ]);
    await step(other.root, forgeOf([failed]), minutes(20));
    expect(written().map(({ paths }) => [...paths].sort())).toEqual([[...wide, "src/f.ts"].sort()]);
  });

  it("names the place the check failed at though the checkout no longer has it", async () => {
    const { root, git, commit } = await repository();
    await push(root, [await commit("src/a.ts"), await commit("src/a.ts")]);
    await git("rm", "-q", "src/outside.ts");
    await git("commit", "-q", "-m", "remove");
    const forge = forgeOf([failed], async () => "src/outside.ts:3");
    await step(root, forge, minutes(10));
    expect(written()[0]!.paths).toEqual(["src/a.ts", "src/outside.ts"]);
  });

  it("lets every head go, with a count, when no forge holds the repository", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const none = forgeOf([failed]);
    none.checks.mockRejectedValue(new CheckForgeError("forge_unsupported"));
    const gone = { kept: 0, givenUp: 0, withoutForge: 2, unread: null };
    expect(await step(root, none, minutes(10))).toEqual(gone);
    expect(failedChecksUnread(gone)).toBeNull();
    expect((await step(root, none, minutes(1_440))).withoutForge).toBe(0);
    expect(none.checks).toHaveBeenCalledOnce();
  });

  it("reads every head due while the cycle has time, and leaves the rest to the next", async () => {
    const { root } = await repository();
    const shas = Array.from({ length: 12 }, (_, at) => (at + 1).toString(16).padStart(40, "0"));
    await push(root, shas);
    let time = 0;
    const slow = forgeOf([{ ...failed, outcome: "passed" }]);
    slow.checks.mockImplementation(async () => {
      time += 10_000;
      return [{ ...failed, outcome: "passed" }];
    });
    await step(root, slow, minutes(1_440), () => time);
    expect(slow.checks.mock.calls).toEqual(shas.slice(0, 6).map((sha) => [sha]));
    await step(root, slow, minutes(1_440), () => time);
    expect(slow.checks).toHaveBeenCalledTimes(12);
    expect((await listPushedHeads(root, minutes(1_440))).heads).toEqual([]);
  });

  it.each([
    ["forge_rate_limited", 1],
    ["forge_signed_out", 1],
    ["forge_tool_missing", 1],
    ["forge_refused", 3],
    ["forge_unanswered", 3],
  ] as const)("after %s asks about %i of 3 heads", async (code, asked) => {
    const { root } = await repository();
    await push(
      root,
      [1, 2, 3].map((at) => at.toString(16).padStart(40, "0")),
    );
    const refusing = forgeOf([failed]);
    refusing.checks.mockRejectedValue(new CheckForgeError(code));
    expect((await step(root, refusing, minutes(1_440))).unread?.heads).toBe(asked);
    expect(refusing.checks).toHaveBeenCalledTimes(asked);
    expect((await listPushedHeads(root, minutes(1_440))).heads).toHaveLength(3);
  });

  it("keeps a head a day old when the request limit is reached while its reason is read", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts"), await commit("c.ts")]);
    const limited = forgeOf([failed], async () =>
      Promise.reject(new CheckForgeError("forge_rate_limited")),
    );
    const { kept, unread } = await step(root, limited, minutes(1_440));
    expect({ kept, heads: unread?.heads }).toEqual({ kept: 0, heads: 1 });
    expect(limited.checks).toHaveBeenCalledOnce();
    expect(written()).toEqual([]);
    expect((await listPushedHeads(root, minutes(1_440))).heads).toHaveLength(3);
  });

  it("asks again after an hour, however old the head, when its checks could not be read", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const forge = forgeOf([failed]);
    forge.checks.mockRejectedValue(new CheckForgeError("forge_unanswered"));
    for (const at of [600, 659, 660]) await step(root, forge, minutes(at));
    expect(forge.checks).toHaveBeenCalledTimes(2);
  });

  it("keeps a head while nobody is signed in to the forge", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const signedOut = forgeOf([failed]);
    signedOut.checks.mockRejectedValue(new CheckForgeError("forge_signed_out"));
    const { unread } = await step(root, signedOut, minutes(10));
    expect(unread).toMatchObject({
      heads: 1,
      reason: expect.stringMatching(/^forge_signed_out: /u),
    });
    expect((await listPushedHeads(root, minutes(10))).heads).toHaveLength(2);
  });

  it("keeps nothing and lets the head go when no check failed", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts")]);
    const passed = forgeOf([{ ...failed, outcome: "passed" }]);
    expect(await step(root, passed, minutes(1_440))).toEqual({
      kept: 0,
      givenUp: 0,
      withoutForge: 0,
      unread: null,
    });
    expect(await readdir(resolve(root, PUSHED_HEADS))).toEqual([]);
  });

  it("waits for running checks an hour, then as long again as it had, and a day at most", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const forge = forgeOf([
      failed,
      { ...failed, id: "2", check: "Slow", name: "Slow", outcome: null },
    ]);
    expect((await step(root, forge, minutes(10))).unread).toBeNull();
    await step(root, forge, minutes(69));
    expect(forge.checks).toHaveBeenCalledTimes(1);
    await step(root, forge, minutes(70));
    expect(forge.checks).toHaveBeenCalledTimes(2);
    // Read 70 minutes after the push, so not before 140. Read at 800, it is due at the day's end, not at 1,600.
    for (const at of [139, 140, 800, 1_439]) await step(root, forge, minutes(at));
    expect(forge.checks).toHaveBeenCalledTimes(4);
    expect(written()).toEqual([]);
    expect((await step(root, forge, minutes(1_440))).kept).toBe(2);
  });

  it("does not wait for a report nobody closed once a check failed", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const report = { ...failed, id: "2", check: "Summary", name: "Summary", report: true };
    const forge = forgeOf([failed, { ...report, outcome: null, completedAt: null }]);
    expect((await step(root, forge, minutes(20))).kept).toBe(1);
    expect((await listPushedHeads(root, minutes(20))).heads).toHaveLength(1);
  });

  it("keeps a head it could not read, says so every cycle, and reads it again", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const down: CheckForge = {
      checks: async () => Promise.reject(new Error("forge down")),
      reason: async () => null,
    };
    const unread = {
      kept: 0,
      givenUp: 0,
      withoutForge: 0,
      unread: { heads: 1, reason: "forge down" },
    };
    expect(await step(root, down, minutes(10))).toEqual(unread);
    // A cycle that reads nothing still reports the wait, so the failure is not cleared unread.
    expect(await step(root, down, minutes(15))).toEqual(unread);
    expect(failedChecksUnread(unread)).toBe("1 pushed commits wait unread: forge down");
    expect(await step(root, forgeOf([failed]), minutes(70))).toEqual({
      kept: 1,
      givenUp: 0,
      withoutForge: 0,
      unread: null,
    });
  });

  it("keeps the failure without its reason once a day passed without one", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts"), await commit("b.ts")]);
    const mute = forgeOf([failed], async () => Promise.reject(new Error("no log")));
    expect((await step(root, mute, minutes(10))).unread).toEqual({ heads: 1, reason: "no log" });
    expect(written()).toEqual([]);
    expect((await step(root, mute, minutes(1_440))).kept).toBe(2);
    expect(written()[0]!.lesson.text).toContain("could not be read");
  });

  it("keeps the head when the store refused the lesson", async () => {
    const { root, commit } = await repository();
    await push(root, [await commit("a.ts")]);
    record.mockResolvedValue("agent_memory_invalid");
    const result = await step(root, forgeOf([failed]), minutes(1_440));
    expect(result.unread?.reason).toContain("agent_memory_invalid");
    expect(await readdir(resolve(root, PUSHED_HEADS))).toHaveLength(1);
  });

  it("counts a head given up after a week, and one past the bound", async () => {
    const { root } = await repository();
    const sha = (at: number) => at.toString(16).padStart(40, "0");
    await push(root, [sha(1)]);
    const given = await step(root, forgeOf([]), minutes(7 * 1_440));
    expect(given.givenUp).toBe(1);
    expect(failedChecksUnread(given)).toBe("1 pushed commits given up unread");
    await push(
      root,
      Array.from({ length: 1_026 }, (_, at) => sha(at + 1)),
    );
    const { heads, givenUp } = await listPushedHeads(root, minutes(1));
    expect(givenUp).toBe(2);
    expect(heads).toHaveLength(1_024);
    expect(heads[0]?.commit).toBe(sha(3));
  });

  it("refuses to keep a head that names no commit or branch", async () => {
    const { root } = await repository();
    await expect(push(root, ["HEAD"])).rejects.toThrow("pushed_head_invalid");
  });
});
