import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { residentGit } from "../src/document-freshness-resident-git.js";
import { gonePaths } from "../src/document-gone-paths.js";

vi.mock("../src/document-freshness-resident-git.js", async (original) => {
  const git = await original<typeof import("../src/document-freshness-resident-git.js")>();
  return { ...git, residentGit: vi.fn(git.residentGit) };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-gone-paths-"));
  execFileSync("git", ["-C", root, "init", "-q"]);
  vi.mocked(residentGit).mockClear();
});
afterEach(() => rm(root, { recursive: true, force: true }));

const nothingTracked = { paths: new Set<string>(), elsewhere: new Set<string>() };

it("asks Git once however many paths stand at or behind a link", async () => {
  await mkdir(resolve(root, "packages/lib"), { recursive: true });
  await writeFile(resolve(root, ".gitignore"), "dist/\n");
  await symlink("packages/lib", resolve(root, "lib"));
  const behind = Array.from({ length: 20 }, (_, at) => `lib/deep/${at}.ts`);
  const gone = await gonePaths(root, nothingTracked, ["lib", ...behind, "src/a.ts", "dist/b.js"]);
  expect([...gone]).toEqual(["src/a.ts"]);
  expect(residentGit).toHaveBeenCalledTimes(1);
});

it("leaves out alone a path that Git refuses for another reason", async () => {
  const { residentGit: git } = await vi.importActual<
    typeof import("../src/document-freshness-resident-git.js")
  >("../src/document-freshness-resident-git.js");
  vi.mocked(residentGit).mockImplementation(async (at, args, input) => {
    if (input?.includes("src/refused.ts") !== true) return git(at, args, input);
    throw Object.assign(new Error("fatal: refused"), { code: 128 });
  });
  const paths = ["src/a.ts", "src/b.ts", "src/refused.ts", "src/c.ts"];
  const gone = await gonePaths(root, nothingTracked, paths);
  expect([...gone]).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
});
