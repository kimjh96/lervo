// `lervo doctor`, `lervo trace`, and the knowledge reads promise to change nothing. Opening a
// project's storage makes its event store, so each looks first whether the folder has one, and says
// only what it saw.
import { lstat, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { collectLocalKnowledgeSources } from "@lervo/repository-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { inspectTerminalLifecycle } from "../src/terminal-lifecycle-inspection.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

const NO_STORE = "There is no Lervo event store in this folder, and reading makes none.";
const RUN = "run_reading_makes_none";
const DELIBERATION = "dlb_reading_makes_none";

let fixture: ClaimFixture;
beforeEach(async () => {
  fixture = await claimFixture();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fixture.cleanup();
});

async function cli(cwd: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    args,
    { cwd, stdout: (message) => out.push(message), stderr: (message) => err.push(message) },
    { inspectDoctorEnvironment: async () => [] },
  );
  return { code, stdout: out.join(""), stderr: err.join("") };
}

const storeExists = (root: string): Promise<boolean> =>
  lstat(resolveProjectPaths(root).eventDatabase).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );

/** The event check of the report that `lervo doctor --json` prints. */
async function doctorCheck(root: string): Promise<unknown> {
  const { stdout } = await cli(root, ["doctor", "--scope", "knowledge", "--json"]);
  const { checks } = JSON.parse(stdout) as { checks: { checkId: string }[] };
  return checks.find((check) => check.checkId === "event_chain");
}

/** Takes away what the fixture recorded, as in a project Lervo never recorded in. */
async function neverRecorded(root: string): Promise<string> {
  await rm(resolve(resolveProjectPaths(root).eventDatabase, ".."), {
    recursive: true,
    force: true,
  });
  expect(await storeExists(root)).toBe(false);
  return root;
}

describe("a command that only reads", () => {
  it.each([
    [["trace"]],
    [["trace", RUN]],
    [["trace", "--full"]],
    [["trace", "--work", `wrk_${"0".repeat(24)}`]],
    [["trace", "--deliberation", DELIBERATION]],
    [["doctor", "--deliberation", DELIBERATION]],
  ])("%j says that nothing was recorded, and makes no store", async (args) => {
    const root = await neverRecorded(fixture.repository);
    const { code, stderr } = await cli(root, args);
    expect(code).toBe(1);
    expect(stderr).toContain("project_records_missing");
    expect(stderr).toContain(NO_STORE);
    expect(await storeExists(root)).toBe(false);
  });

  it("names the repository that has the records when it runs in a linked worktree", async () => {
    await (await openProjectStorage(fixture.repository)).close();
    const worktree = await neverRecorded(fixture.first.worktree);
    const there = `run the command again with --root ${await realpath(fixture.repository)}`;
    const trace = await cli(worktree, ["trace"]);
    expect(trace.code).toBe(1);
    expect(trace.stderr).toContain(there);
    // The chain that has the records was not checked, so the check is unknown and not healthy.
    const text = await cli(worktree, ["doctor", "--scope", "knowledge"]);
    expect(text.code).toBe(1);
    expect(text.stdout).toMatch(/unknown {2}event source \(0\) · There is no Lervo event store/u);
    expect(text.stdout).toContain(there);
    expect(await doctorCheck(worktree)).toMatchObject({
      status: "unknown",
      source: "in_repository",
    });
    expect(await storeExists(worktree)).toBe(false);
  });

  it("does not send a linked worktree to a repository that has no store either", async () => {
    const root = await neverRecorded(fixture.repository);
    const worktree = await neverRecorded(fixture.first.worktree);
    const { code, stderr } = await cli(worktree, ["trace"]);
    expect(code).toBe(1);
    expect(stderr).toContain(NO_STORE);
    expect(stderr).not.toContain("--root");
    expect(await doctorCheck(worktree)).toMatchObject({ status: "healthy", source: "missing" });
    expect(await storeExists(worktree)).toBe(false);
    expect(await storeExists(root)).toBe(false);
  });

  it("does not call a store that is gone healthy while recorded files are left", async () => {
    const root = await neverRecorded(fixture.repository);
    const { cas } = resolveProjectPaths(root);
    // Empty folders alone are not a sign of a lost store.
    await mkdir(resolve(cas, "sha256"), { recursive: true });
    expect(await doctorCheck(root)).toMatchObject({ status: "healthy", source: "missing" });
    await writeFile(resolve(cas, "sha256", "0".repeat(64)), "recorded");
    const lost = `There is no Lervo event store in ${root}, but files that Lervo recorded`;
    const text = await cli(root, ["doctor", "--scope", "knowledge"]);
    expect(text.code).toBe(1);
    expect(text.stdout).toContain(`unknown  event source (0) · ${lost}`);
    expect(await doctorCheck(root)).toMatchObject({ status: "unknown", source: "content_left" });
    const trace = await cli(root, ["trace"]);
    expect(trace.code).toBe(1);
    expect(trace.stderr).toContain(lost);
    expect(await storeExists(root)).toBe(false);
  });

  it.each([[["state", "status"]], [["state", "prune"]]])(
    "%j looks at the state and makes no store",
    async (args) => {
      for (const root of [fixture.repository, fixture.first.worktree]) {
        await neverRecorded(root);
        const { code, stderr } = await cli(root, args);
        expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
        expect(await storeExists(root)).toBe(false);
      }
    },
  );

  it("doctor checks the rest and says that there is no store", async () => {
    const root = await neverRecorded(fixture.repository);
    const text = await cli(root, ["doctor", "--scope", "knowledge"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(`healthy  event source (0) · ${NO_STORE}`);
    expect(await doctorCheck(root)).toMatchObject({ observedCount: 0, source: "missing" });
    expect(await storeExists(root)).toBe(false);
  });

  it("doctor says nothing of the kind of a store that holds no event", async () => {
    await (await openProjectStorage(fixture.repository)).close();
    expect(await doctorCheck(fixture.repository)).not.toHaveProperty("source");
  });

  it("a knowledge query answers from the documents", async () => {
    const root = await neverRecorded(fixture.repository);
    const { code, stderr } = await cli(root, ["knowledge", "query", "start the service"]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(await storeExists(root)).toBe(false);
  });

  it("a managed search finds no recorded source", async () => {
    const root = await neverRecorded(fixture.repository);
    expect(await collectLocalKnowledgeSources(root)).toEqual([]);
    expect(await storeExists(root)).toBe(false);
  });

  it("a look at the lifecycle outside a turn finds no workstream", async () => {
    const root = await neverRecorded(fixture.repository);
    const { issues } = await inspectTerminalLifecycle(root);
    expect(issues).toContainEqual({
      code: "workstream_missing",
      command: "lervo workstream start --stdin",
    });
    expect(await storeExists(root)).toBe(false);
  });
});
