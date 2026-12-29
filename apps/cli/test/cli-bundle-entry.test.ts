import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

it("the built CLI prints the usage text its sources give", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-cli-bundle-usage-"));
  roots.push(root);
  const { stdout, stderr } = await run(process.execPath, [bundledEntry, "--help"], {
    cwd: root,
    env: { ...process.env, HOME: root, [STARTUP_EFFECTS_VARIABLE]: "skip" },
  });
  expect(stderr).toBe("");
  expect(stdout).toBe(cliUsage);
});

// ADR-1102: each command's code is a file of its own, loaded when the command runs. A file the
// split left out, or one that runs before what it needs, fails here.
it("the built CLI's own files all load", async () => {
  const { outputs } = JSON.parse(
    await readFile(join(dirname(bundledEntry), "bin.metafile.json"), "utf8"),
  ) as { outputs: Record<string, { entryPoint?: string }> };
  const files = Object.entries(outputs).flatMap(([path, { entryPoint }]) =>
    entryPoint?.startsWith("apps/cli/src/") &&
    /^repository-runtime-(?!knowledge-gate\.js$).*\.js$/u.test(basename(path))
      ? [pathToFileURL(join(dirname(bundledEntry), basename(path))).href]
      : [],
  );
  expect(files.length).toBeGreaterThan(50);
  const root = await mkdtemp(join(tmpdir(), "lervo-cli-bundle-files-"));
  roots.push(root);
  const script = `for (const file of ${JSON.stringify(files)}) await import(file);`;
  const { stdout, stderr } = await run(
    process.execPath,
    ["--input-type=module", "--eval", script],
    { cwd: root, env: { ...process.env, HOME: root, [STARTUP_EFFECTS_VARIABLE]: "skip" } },
  );
  expect({ stdout, stderr }).toEqual({ stdout: "", stderr: "" });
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
