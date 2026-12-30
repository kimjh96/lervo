// `lervo doctor`, `lervo trace`, and the knowledge reads promise to change nothing. Opening a
// project's storage makes its event store, so each asks first whether one was ever made.
import { lstat, realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { collectLocalKnowledgeSources } from "@lervo/repository-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { inspectTerminalLifecycle } from "../src/terminal-lifecycle-inspection.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

const NO_STORE = "Lervo has recorded nothing in this project yet, and reading makes no store.";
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
    const { code, stderr } = await cli(worktree, ["trace"]);
    expect(code).toBe(1);
    expect(stderr).toContain(`--root ${await realpath(fixture.repository)}`);
    expect(await storeExists(worktree)).toBe(false);
  });

  it("doctor checks the rest and says that there is no store", async () => {
    const root = await neverRecorded(fixture.repository);
    const text = await cli(root, ["doctor", "--scope", "knowledge"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(`event source (0) · ${NO_STORE}`);
    const json = await cli(root, ["doctor", "--scope", "knowledge", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      checks: [{ checkId: "event_chain", observedCount: 0, source: "never_made" }],
    });
    expect(await storeExists(root)).toBe(false);
  });

  it("doctor says nothing of the kind of a store that holds no event", async () => {
    await (await openProjectStorage(fixture.repository)).close();
    const { stdout } = await cli(fixture.repository, ["doctor", "--scope", "knowledge", "--json"]);
    expect(JSON.parse(stdout).checks[0]).not.toHaveProperty("source");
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
