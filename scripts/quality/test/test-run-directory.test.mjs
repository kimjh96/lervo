import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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

/**
 * Makes a file no removal can take, several levels down. Node's own retry counts EPERM again at
 * every level; only macOS lets a file's owner cause it, so elsewhere the folder is closed instead.
 */
async function lockIn(run) {
  const folder = resolve(run, "a/b/c");
  const file = resolve(folder, "registry.json");
  await mkdir(folder, { recursive: true });
  await writeFile(file, "{}");
  if (process.platform !== "darwin") {
    await chmod(folder, 0o500);
    return { code: "EACCES", open: () => chmod(folder, 0o700) };
  }
  const flag = (value) => execFileSync("/usr/bin/chflags", [value, file]);
  flag("uchg");
  return { code: "EPERM", open: () => flag("nouchg") };
}

it("names a folder it cannot remove, at the start and at the end, and goes on in time", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const killed = resolve(parent, await leftBy(endedProcess()));
  const locks = [await lockIn(killed)];
  try {
    let run;
    const end = await startRun({ provide: (_name, value) => (run = value) });
    const stays = (directory) => [`A test run's folder stays: ${directory} (${locks[0].code})`];
    expect(warned.mock.calls).toEqual([stays(killed)]);
    locks.push(await lockIn(run));
    await end();
    expect(warned.mock.calls).toEqual([stays(killed), stays(run)]);
  } finally {
    warned.mockRestore();
    for (const lock of locks) await lock.open();
  }
}, 10_000);
