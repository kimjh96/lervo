import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, expect, inject, it, vi } from "vitest";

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

it("keeps what a test makes in its temporary or home directory inside its run's folder", () => {
  const run = inject("lervoTestRunDirectory");
  expect(run).toMatch(/\/lervo-test-run-\d+-[^/]+$/u);
  vi.unstubAllEnvs();
  // A run that records functions gives each test file a directory of its own in it (ADR-1227).
  expect([tmpdir(), dirname(tmpdir())]).toContain(run);
  expect(dirname(homedir())).toBe(run);
});

it("leaves nothing of a failed test, and the next run takes what a killed one left", async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const project = resolve(parent, "project");
  const temporary = resolve(parent, "temporary");
  await mkdir(project);
  await mkdir(temporary);
  const home = resolve(parent, "home");
  await mkdir(home);
  const lib = resolve(root, "scripts/quality/lib");
  await writeFile(
    resolve(project, "vitest.config.mjs"),
    `export default { test: ${JSON.stringify({
      include: ["*.test.mjs"],
      globals: true,
      globalSetup: [resolve(lib, "test-run-directory.mjs")],
      setupFiles: [resolve(lib, "test-user-state-isolation.mjs")],
    })} };`,
  );
  // A test that leaves a folder in each place and fails, or, when told to, kills its whole run half way.
  await writeFile(
    resolve(project, "leaves.test.mjs"),
    `import { mkdtempSync } from "node:fs";
     import { homedir, tmpdir } from "node:os";
     import { basename, join } from "node:path";
     it("leaves a folder", () => {
       mkdtempSync(join(tmpdir(), "left-behind-"));
       mkdtempSync(join(homedir(), "left-behind-"));
       if (process.env.KILLS_RUN) process.kill(Number(/^lervo-test-run-(\\d+)-/u.exec(basename(tmpdir()))[1]), "SIGKILL");
       throw new Error("fails after it");
     });`,
  );
  const vitest = (more = {}) =>
    spawnSync(
      process.execPath,
      [resolve(root, "node_modules/vitest/vitest.mjs"), "run", "--root", project],
      { env: { ...process.env, TMPDIR: temporary, HOME: home, ...more }, encoding: "utf8" },
    );
  const left = () => readdir(temporary);

  const killed = vitest({ KILLS_RUN: "1" });
  expect(killed.signal).toBe("SIGKILL");
  const [run, ...others] = await left();
  expect(others).toEqual([]);
  // What Vitest itself made is there too, so the next run takes it with the run's folder.
  expect(await readdir(resolve(temporary, run))).toContain("vitest");

  const failed = vitest();
  expect(failed.stdout + failed.stderr).toContain("fails after it");
  expect(failed.status).toBe(1);
  expect(await left()).toEqual([]);
  expect(await readdir(home)).toEqual([]);
}, 30_000);
