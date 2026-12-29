import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, it } from "vitest";

import { cliUsage } from "../src/cli-usage.js";
import { STARTUP_EFFECTS_VARIABLE } from "../src/startup-effects.js";

const run = promisify(execFile);
const bundledEntry = resolve(import.meta.dirname, "../dist/bin.js");
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// The bundle points the entry's `./main.js` at the shipped repository runtime, so a name the entry
// imports that the runtime does not export is undefined only in the built CLI: source tests pass.
it("the built CLI entry finds every name it imports from the runtime and runs a command", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-cli-bundle-entry-"));
  roots.push(root);
  const { stdout, stderr } = await run(process.execPath, [bundledEntry, "--version"], {
    cwd: root,
    env: { ...process.env, HOME: root, [STARTUP_EFFECTS_VARIABLE]: "skip" },
  });
  expect(stderr).toBe("");
  expect(stdout).toMatch(/^lervo \S+\n$/);
});

// ADR-1102: each command's code is a file of its own. The usage text names every command, so this
// loads them all; a file the split left out, or loaded before what it needs, fails here.
it("the built CLI loads every command's code", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-cli-bundle-usage-"));
  roots.push(root);
  const { stdout, stderr } = await run(process.execPath, [bundledEntry, "--help"], {
    cwd: root,
    env: { ...process.env, HOME: root, [STARTUP_EFFECTS_VARIABLE]: "skip" },
  });
  expect(stderr).toBe("");
  expect(stdout).toBe(cliUsage);
});

// pli_a46381fb: a Git hook waits two seconds for the gate. A copy of the built CLI without the
// file every other command starts from shows that the gate neither loads it nor needs it.
it("the built CLI entry runs the Git hooks' gate without the other commands' start", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-cli-bundle-gate-"));
  roots.push(root);
  const otherCommands = join(dirname(bundledEntry), "repository-runtime-cli.js");
  await cp(dirname(bundledEntry), join(root, "dist"), {
    recursive: true,
    filter: (source) => source !== otherCommands,
  });
  await cp(resolve(import.meta.dirname, "../package.json"), join(root, "package.json"));
  const options = {
    cwd: root,
    env: { ...process.env, HOME: root, [STARTUP_EFFECTS_VARIABLE]: "skip" },
  };
  const entry = join(root, "dist/bin.js");
  await expect(run(process.execPath, [entry, "--version"], options)).rejects.toThrow(
    "repository-runtime-cli.js",
  );
  await expect(
    run(process.execPath, [entry, "knowledge", "gate", "--action", "merge"], options),
  ).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining("--action is commit or push"),
  });
});
