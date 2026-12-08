import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

// Every Git command the turn end runs goes through `execFile`; the clock moves past the turn end's
// bound once `k` of them have finished, so each step after the k-th must see the bound.
const git = vi.hoisted(() => ({
  on: false,
  started: [] as number[],
  finished: 0,
  bound: 0,
  /** The turn's own files the turn end read after the bound passed. */
  lateReads: [] as string[],
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const lstat = (path: string, ...rest: unknown[]) => {
    if (git.on && git.finished >= git.bound && /(runtime\.ts|notes\.txt)$/.test(String(path)))
      git.lateReads.push(String(path));
    return (real.lstat as (...forwarded: unknown[]) => unknown)(path, ...rest);
  };
  return { ...real, lstat, default: { ...real, lstat } };
});
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const run = promisify(real.execFile);
  const execFile = (...args: unknown[]) =>
    (real.execFile as (...forwarded: unknown[]) => unknown)(...args);
  Object.assign(execFile, {
    [promisify.custom]: (file: string, argv: string[], options: object) => {
      if (!git.on || file !== "git") return run(file, argv, options);
      git.started.push(git.finished);
      return run(file, argv, options).finally(() => {
        git.finished += 1;
      });
    },
  });
  return { ...real, execFile };
});

const { refreshRelationWeb } =
  await import("../../../packages/repository-knowledge/src/relation-web-refresh.js");
const { readRelationWebStore, RELATION_WEB_STATE_PATH } =
  await import("../../../packages/repository-knowledge/src/relation-web-store.js");
const { readDocumentFreshnessSuspicionSets, readDocumentFreshnessUncheckedChanges } =
  await import("../../../packages/repository-knowledge/src/document-freshness-suspicion-store.js");
const { freshnessBlockAtStop } = await import("../src/terminal-freshness-turn-end.js");
const { writePreparedRepositorySnapshot } = await import("../src/terminal-prepared-snapshot.js");
const { captureTerminalRepositorySnapshot } =
  await import("../src/terminal-repository-snapshot.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("starts no Git command, web write, or suspicion set once the turn end's bound passes at any step (pli_0112a7d7)", async () => {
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
  const uncheckedPath = resolve(root, ".lervo/state/knowledge/freshness-suspicions/unchecked.json");

  const frozen = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() =>
    git.finished >= git.bound ? frozen + 2_600 : frozen,
  );
  for (git.bound = 1; ; git.bound += 1) {
    const bound = git.bound;
    git.started = [];
    git.finished = 0;
    git.lateReads = [];
    await rm(uncheckedPath, { force: true });
    git.on = true;
    const block = await freshnessBlockAtStop({
      workingDirectory: root,
      providerSessionId: "session-steps",
      observationId,
      turnStartedAt,
      now: new Date(),
    });
    git.on = false;
    // The turn end ran every Git command before the bound reached it: the steps are all covered.
    if (git.started.length < bound) {
      expect(block).toContain("docs/specs/runtime.md");
      break;
    }
    const step = `after Git command ${bound}`;
    expect(git.started, step).toEqual(Array.from({ length: bound }, (_, index) => index));
    expect(git.lateReads, step).toEqual([]);
    expect(block, step).toBeNull();
    expect(
      readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH))?.observedRevision,
      step,
    ).toBe(base);
    expect(await readDocumentFreshnessSuspicionSets(root), step).toEqual([]);
    expect(
      (await readDocumentFreshnessUncheckedChanges(root)).map((change) => change.reasonCode),
      step,
    ).toEqual(["deadline_exceeded"]);
  }
  // The turn end reads the turn's change, its authored files, and the core's tracked files and head.
  expect(git.bound).toBeGreaterThan(10);
}, 60_000);
