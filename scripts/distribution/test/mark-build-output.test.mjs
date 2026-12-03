import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { markBuildOutput } from "../mark-build-output.mjs";

const roots = [];
const SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function put(root, path, text = "x") {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-build-output-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", root]);
  await put(root, ".gitignore", "dist/\n");
  for (const path of ["package.json", "packages/a/package.json", "fixtures/b/package.json"])
    await put(root, path, "{}");
  await put(root, "fixtures/b/dist/kept.js");
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", ["-C", root, "add", "-f", "fixtures/b/dist/kept.js"]);
  return root;
}

const status = (root) =>
  execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" });

describe("marking the build output (ADR-0700)", () => {
  it("tags each package's ignored dist, so a finished worktree may go", async () => {
    const root = await repository();
    await put(root, "dist/index.js");
    await put(root, "packages/a/dist/index.js");
    expect(await markBuildOutput(root)).toEqual(["dist", "packages/a/dist"]);
    for (const output of ["dist", "packages/a/dist"])
      expect(await readFile(resolve(root, output, "CACHEDIR.TAG"), "utf8")).toMatch(
        new RegExp(`^${SIGNATURE}\n`, "u"),
      );
    expect(await markBuildOutput(root)).toEqual([]);
  });

  it("leaves a dist Git tracks, and a package that built nothing", async () => {
    const root = await repository();
    const before = status(root);
    expect(await markBuildOutput(root)).toEqual([]);
    expect(status(root)).toBe(before);
    await expect(readFile(resolve(root, "packages/a/dist/CACHEDIR.TAG"))).rejects.toThrow();
  });
});
