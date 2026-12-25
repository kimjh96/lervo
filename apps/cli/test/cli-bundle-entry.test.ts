import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

// pli_a46381fb: a Git hook waits two seconds for the gate. A copy of the built CLI without the
// runtime every other command loads shows that the gate neither loads it nor needs it.
it("the built CLI entry runs the Git hooks' gate without the whole runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-cli-bundle-gate-"));
  roots.push(root);
  const wholeRuntime = join(dirname(bundledEntry), "repository-runtime.js");
  await cp(dirname(bundledEntry), join(root, "dist"), {
    recursive: true,
    filter: (source) => source !== wholeRuntime,
  });
  await cp(resolve(import.meta.dirname, "../package.json"), join(root, "package.json"));
  const options = {
    cwd: root,
    env: { ...process.env, HOME: root, [STARTUP_EFFECTS_VARIABLE]: "skip" },
  };
  const entry = join(root, "dist/bin.js");
  await expect(run(process.execPath, [entry, "--version"], options)).rejects.toThrow(
    "repository-runtime.js",
  );
  await expect(
    run(process.execPath, [entry, "knowledge", "gate", "--action", "merge"], options),
  ).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining("--action is commit or push"),
  });
});
