import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

// Every Git command the turn end runs goes through `execFile`, and every read of the turn's own
// files goes through `lstat`. The clock moves past the turn end's bound once `bound` Git commands
// have finished or `readBound` such reads have started, so each step after that must see the bound.
const git = vi.hoisted(() => ({
  on: false,
  started: [] as number[],
  finished: 0,
  bound: 0,
  reads: 0,
  readBound: Infinity,
  /** Whether a read of the turn's own files never answers, as on a disk that stopped. */
  readsHang: false,
  /** Whether finding the checkouts the turn's calls reached never answers. */
  reachedHangs: false,
  /** The turn's own files the turn end read after the bound passed. */
  lateReads: [] as string[],
  /** The Git commands the turn end started after the read bound passed. */
  lateCommands: [] as string[],
}));
const TURN_FILE = /(runtime\.ts|notes\.txt)$/;
const pastBound = () => git.finished >= git.bound || git.reads >= git.readBound;
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const lstat = (path: string, ...rest: unknown[]) => {
    if (git.on && TURN_FILE.test(String(path))) {
      if (pastBound()) git.lateReads.push(String(path));
      git.reads += 1;
      if (git.readsHang) return new Promise(() => undefined);
    }
    return (real.lstat as (...forwarded: unknown[]) => unknown)(path, ...rest);
  };
  return { ...real, lstat, default: { ...real, lstat } };
});
/** Counts the Git commands a step runs through one of the two owners of `execFile`. */
const countingGit = vi.hoisted(() => async (real: typeof import("node:child_process").execFile) => {
  const { promisify } = await import("node:util");
  const run = promisify(real);
  const execFile = (...args: unknown[]) => (real as (...forwarded: unknown[]) => unknown)(...args);
  Object.assign(execFile, {
    [promisify.custom]: (file: string, argv: string[], options: object) => {
      if (!git.on || file !== "git") return run(file, argv, options);
      git.started.push(git.finished);
      if (git.reads >= git.readBound) git.lateCommands.push(argv.join(" "));
      const running = run(file, argv, options);
      const counted = running.finally(() => {
        git.finished += 1;
      });
      // Like Node's own promise, it carries the child, whose input a step may write.
      return Object.assign(counted, { child: running.child });
    },
  });
  return execFile;
});
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, execFile: await countingGit(real.execFile) };
});
vi.mock("@lervo/bounded-process", async (original) => {
  const real = await original<typeof import("@lervo/bounded-process")>();
  return { ...real, execFile: await countingGit(real.execFile) };
});
vi.mock("../src/terminal-turn-reached-checkouts.js", async (original) => {
  const real = await original<typeof import("../src/terminal-turn-reached-checkouts.js")>();
  const reachedCheckouts: typeof real.reachedCheckouts = (turn) =>
    git.reachedHangs ? new Promise(() => undefined) : real.reachedCheckouts(turn);
  return { ...real, reachedCheckouts };
});

vi.mock("@lervo/repository-knowledge", async (original) => {
  const { notingFreshnessHandover } = await import("./freshness-handover-fixture.js");
  return notingFreshnessHandover(await original<typeof import("@lervo/repository-knowledge")>());
});

const {
  listOpenDocumentFreshnessSuspicions,
  readRelationWebStore,
  refreshRelationWeb,
  RELATION_WEB_STATE_PATH,
} = await import("@lervo/repository-knowledge");
const { checkedTurnEnds, forgetFreshnessHandover, handedMisses } =
  await import("./freshness-handover-fixture.js");
const { terminalProviderSessionDigest } = await import("../src/terminal-event-coordinates.js");
const { freshnessBlockAtStop } = await import("../src/terminal-freshness-turn-end.js");
const { writePreparedRepositorySnapshot } = await import("../src/terminal-prepared-snapshot.js");
const { captureTerminalRepositorySnapshot } =
  await import("../src/terminal-repository-snapshot.js");

/** No look for older unlinked documents fails in these scenes. */
const unreported = (line: string): never => {
  throw new Error(line);
};

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  forgetFreshnessHandover();
  git.bound = 0;
  git.readBound = Infinity;
  git.readsHang = false;
  git.reachedHangs = false;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose turn committed a change to a file a document names and left a new file. */
async function turnWithChange() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-end-steps-"));
  roots.push(root);
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  run("init", "-q", "-b", "main");
  run("config", "user.name", "Someone");
  run("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_turnendsteps" }));
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  run("add", "-A");
  run("commit", "-q", "-m", "start");
  await refreshRelationWeb(root, { commands: [], now: new Date() });
  const base = run("rev-parse", "HEAD");
  // A second's gap keeps the reflog's whole-second time of the first commit outside the turn.
  await new Promise((done) => setTimeout(done, 1100));
  const observationId = "tobs_turnendsteps001";
  await writePreparedRepositorySnapshot(root, {
    schemaVersion: 1,
    observationId,
    ...(await captureTerminalRepositorySnapshot(root)),
  });
  const turnStartedAt = new Date();
  await write("src/runtime.ts", "export const alive = false;\n");
  run("add", "-A");
  run("commit", "-q", "-m", "change the runtime");
  await write("notes.txt", "not yet committed\n");
  const frozen = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => (pastBound() ? frozen + 2_600 : frozen));
  /** One turn end from a clean count, with nothing noted of the run before. */
  const stop = async () => {
    git.started = [];
    git.finished = 0;
    git.reads = 0;
    git.lateReads = [];
    git.lateCommands = [];
    forgetFreshnessHandover();
    git.on = true;
    try {
      return await freshnessBlockAtStop(
        {
          workingDirectory: root,
          providerSessionId: "session-steps",
          terminalSessionDigest: terminalProviderSessionDigest("claude", "session-steps"),
          observationId,
          turnStartedAt,
          now: new Date(),
        },
        unreported,
      );
    } finally {
      git.on = false;
    }
  };
  /** What a turn end the bound stopped leaves: no block, the old web, and one unchecked change. */
  const expectStopped = async (block: string | null, step: string) => {
    expect(block, step).toBeNull();
    expect(
      readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH))?.observedRevision,
      step,
    ).toBe(base);
    expect(checkedTurnEnds(root), step).toEqual([]);
    expect(await listOpenDocumentFreshnessSuspicions(root), step).toEqual([]);
    const missed = handedMisses(root);
    expect(
      missed.map((change) => change.reasonCode),
      step,
    ).toEqual(["deadline_exceeded"]);
    // The knowledge package names the step of its own check that used the time.
    return missed[0]?.failedStep ?? "its own check";
  };
  return { stop, expectStopped };
}

it("starts no Git command, web write, or suspicion set once the turn end's bound passes at any step (pli_0112a7d7)", async () => {
  const { stop, expectStopped } = await turnWithChange();
  const failedSteps = new Set<string>();
  for (git.bound = 1; ; git.bound += 1) {
    const bound = git.bound;
    const block = await stop();
    // The turn end ran every Git command before the bound reached it: the steps are all covered.
    if (git.started.length < bound) {
      expect(block).toContain("docs/specs/runtime.md");
      break;
    }
    const step = `after Git command ${bound}`;
    expect(git.started, step).toEqual(Array.from({ length: bound }, (_, index) => index));
    expect(git.lateReads, step).toEqual([]);
    failedSteps.add(await expectStopped(block, step));
  }
  // The record says whether reading the turn, or the check itself, used the time.
  expect([...failedSteps]).toEqual(["turn_change", "its own check"]);
  // The turn end reads the turn's change, its authored files, and the core's tracked files and head.
  expect(git.bound).toBeGreaterThan(10);
}, 60_000);

it("starts no Git command or further read once the bound passes while it reads the turn's files", async () => {
  const { stop, expectStopped } = await turnWithChange();
  git.bound = Infinity;
  for (git.readBound = 1; ; git.readBound += 1) {
    const readBound = git.readBound;
    const block = await stop();
    // The turn end read every file before the bound reached it: the reads are all covered.
    if (git.reads < readBound) {
      expect(block).toContain("docs/specs/runtime.md");
      break;
    }
    const step = `after file read ${readBound}`;
    // The read that passed the bound is the last one, and no Git command follows it, including the
    // `ls-files` that finds the turn's authored files right after the reads.
    expect(git.lateReads, step).toEqual([]);
    expect(git.reads, step).toBe(readBound);
    expect(git.lateCommands, step).toEqual([]);
    await expectStopped(block, step);
  }
  // The turn changed `src/runtime.ts` and wrote `notes.txt`; the turn end reads both.
  expect(git.readBound).toBeGreaterThan(2);
}, 60_000);

it("answers at the hook's own bound when a read never does, and records the change unchecked", async () => {
  const { stop, expectStopped } = await turnWithChange();
  git.bound = Infinity;
  git.readsHang = true;
  // No step sees a bound pass here: the read that hangs is what the turn end waits for.
  const block = await stop();
  expect(git.reads).toBeGreaterThan(0);
  expect(await expectStopped(block, "a read that hangs")).toBe("hook_bound");
});

it("names the hook's bound when it passes before the turn's checkouts are known", async () => {
  const { stop, expectStopped } = await turnWithChange();
  git.bound = Infinity;
  git.reachedHangs = true;
  const block = await stop();
  // The turn end was still finding where the turn worked, so it checked none of the turn's files.
  expect(git.reads).toBe(0);
  expect(await expectStopped(block, "a search for checkouts that hangs")).toBe("hook_bound");
});
