import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { runCli } from "../src/main.js";

const preparation = ".lervo/state/knowledge/indexes/query-preparation";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function run(root: string, args: string[]): Promise<string> {
  const stdout: string[] = [];
  await runCli(args, {
    cwd: root,
    stdout: (message) => stdout.push(message),
    stderr: () => undefined,
  });
  return stdout.join("");
}

it("keeps a lint's readings for the next one and names each one it could not store", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lint-kept-"));
  roots.push(root);
  await writeFile(resolve(root, "main.ts"), "export const value = true;\n");
  await run(root, ["init", "--minimal", "--name", "lint-fixture"]);

  const stored = await run(root, ["knowledge", "lint"]);
  await access(resolve(root, preparation, "file-reads.cache"));
  expect(stored).not.toContain("preparation_cache_");

  const directory = resolve(root, preparation);
  await rm(directory, { recursive: true });
  await mkdir(dirname(directory), { recursive: true });
  await writeFile(directory, "not a directory\n");
  const unstored = await run(root, ["knowledge", "lint"]);
  expect(unstored.startsWith(stored)).toBe(true);
  expect(unstored).toContain(
    "\npreparation_cache_directory_unsafe: Lervo could not store the file-reads preparation cache: its directory under .lervo/state is missing, not a directory, or a link. The next lint prepares it again.\n",
  );
  expect(JSON.parse(await run(root, ["knowledge", "lint", "--json"]))).toMatchObject({
    unstoredPreparationCaches: expect.arrayContaining([
      { cache: "file-reads", code: "preparation_cache_directory_unsafe" },
    ]),
  });
}, 60_000);
