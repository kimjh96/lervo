import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";

import { expect, it } from "vitest";

import { ADE_INPUT_DIRECTORIES, decidesAdeResult } from "../lib/ci-ade-scope.mjs";

const root = resolve(import.meta.dirname, "../../..");
const read = (path) => readFileSync(join(root, path), "utf8");
const files = execFileSync("git", ["ls-files", "--", ...ADE_INPUT_DIRECTORIES], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
}).split("\n");
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/gu;
const RELATIVE_SCRIPT = /\bnode (\.\.\/\S+)/gu;

/** Each file outside the ADE directories that a file in them imports or runs, with that file. */
function readOutside() {
  const outside = [];
  for (const file of files) {
    const pattern = /\.(?:mjs|ts|tsx)$/u.test(file)
      ? RELATIVE_IMPORT
      : file.endsWith("package.json")
        ? RELATIVE_SCRIPT
        : null;
    if (pattern === null || !existsSync(join(root, file))) continue;
    for (const [, specifier] of read(file).matchAll(pattern)) {
      const path = normalize(join(dirname(file), specifier));
      if (ADE_INPUT_DIRECTORIES.some((directory) => path.startsWith(directory))) continue;
      if (existsSync(join(root, path))) outside.push({ file, path });
    }
  }
  return outside;
}

// A verdict is taken from a run on the same ADE files (ADR-1120), so a file the ADE reads and the
// scope does not name could change without the ADE being verified again.
it("names every file outside the ADE directories that the ADE imports or runs", () => {
  const outside = readOutside();
  assert.ok(outside.length > 0, "nothing was read, so nothing was checked");
  expect(outside.filter(({ path }) => !decidesAdeResult(path))).toEqual([]);
});

it("names every workspace package the ADE packages depend on", () => {
  const directories = ADE_INPUT_DIRECTORIES.filter((path) =>
    existsSync(join(root, path, "package.json")),
  );
  const manifests = directories.map((path) => JSON.parse(read(join(path, "package.json"))));
  const known = new Set(manifests.map(({ name }) => name));
  const needed = manifests.flatMap(({ dependencies, devDependencies }) =>
    Object.entries({ ...dependencies, ...devDependencies })
      .filter(([, version]) => version.startsWith("workspace:"))
      .map(([name]) => name),
  );
  assert.ok(needed.length > 0, "nothing was read, so nothing was checked");
  expect(needed.filter((name) => !known.has(name))).toEqual([]);
});
