import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  PREPARATION_CACHE_DIRECTORY,
  snapshotConfiguredKeepingFiles,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import { readStoppedPreparationAttention } from "../src/stopped-preparation-attention.js";

// ADR-0838 item 4: an issue leaves when a command names the cache to whoever ran it. A command that
// says it names one and does not would hide the failure. `terminal declare` runs behind the hooks
// and is covered in `terminal-declaration-kept-readings.test.ts`.

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const shown = async (root: string) =>
  (await readStoppedPreparationAttention([root])).map(({ detail }) => detail?.split(" · ")[0]);

it.each([
  ["knowledge", "lint"],
  ["knowledge", "query", "value"],
  ["terminal", "status"],
])(
  "takes a hook's issue away with %s %s only because its output names the cache",
  async (...args) => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-names-unstored-"));
    roots.push(root);
    const output: string[] = [];
    const io = {
      cwd: root,
      stdout: (message: string) => output.push(message),
      stderr: (message: string) => output.push(message),
    };
    await writeFile(resolve(root, "main.ts"), "export const value = true;\n");
    await runCli(["init", "--minimal", "--name", "names-unstored"], io);
    const folder = resolve(root, PREPARATION_CACHE_DIRECTORY);
    await mkdir(dirname(folder), { recursive: true });
    await writeFile(folder, "not a folder\n");
    await snapshotConfiguredKeepingFiles(root);
    expect(await shown(root)).toEqual(expect.arrayContaining(["file-reads", "source-units"]));

    output.length = 0;
    await runCli(args, io);
    for (const cache of ["file-reads", "source-units"])
      expect(output.join("")).toContain(`could not store the ${cache} preparation cache`);
    expect(await shown(root)).toEqual([]);
  },
  120_000,
);
