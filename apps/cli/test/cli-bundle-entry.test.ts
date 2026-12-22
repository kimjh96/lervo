import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, it } from "vitest";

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
