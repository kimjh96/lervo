import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import startRun from "../lib/test-run-directory.mjs";

let parent;
beforeEach(async () => {
  parent = await mkdtemp(resolve(tmpdir(), "lervo-run-folders-"));
  vi.stubEnv("TMPDIR", parent);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(parent, { recursive: true, force: true });
});

/** A folder a run of process `pid` left, with a file in it. */
async function leftBy(pid) {
  const name = `lervo-test-run-${pid}-aaaaaa`;
  await mkdir(resolve(parent, name, "user-state-aaaaaa"), { recursive: true });
  await writeFile(resolve(parent, name, "user-state-aaaaaa", "registry.json"), "{}");
  return name;
}

/** The number of a process that has ended. */
const endedProcess = () => spawnSync(process.execPath, ["--eval", ""]).pid;

it("gives a run one folder and removes it with all its workers left there", async () => {
  const provided = {};
  const end = await startRun({ provide: (name, value) => (provided[name] = value) });
  const run = provided.lervoTestRunDirectory;
  expect(await readdir(parent)).toEqual([run.slice(parent.length + 1)]);
  await mkdir(resolve(run, "user-state-aaaaaa/knowledge"), { recursive: true });
  await end();
  expect(await readdir(parent)).toEqual([]);
});

it("removes what a killed run left and keeps a running one's folder and any other", async () => {
  const killed = await leftBy(endedProcess());
  const running = await leftBy(process.ppid);
  await mkdir(resolve(parent, "lervo-test-run-notes"));
  await (
    await startRun({ provide: () => {} })
  )();
  expect(existsSync(resolve(parent, killed))).toBe(false);
  expect((await readdir(parent)).sort()).toEqual([running, "lervo-test-run-notes"].sort());
});
