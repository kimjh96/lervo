import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { markPackageOutput } from "../mark-build-output.mjs";

const roots = [];
const SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
const REPOSITORY = resolve(import.meta.dirname, "../../..");
const MARK = "node ../../scripts/distribution/mark-build-output.mjs .";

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
  for (const path of ["packages/a/package.json", "fixtures/b/package.json"]) await put(root, path);
  await put(root, "fixtures/b/dist/kept.js");
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", ["-C", root, "add", "-f", "fixtures/b/dist/kept.js"]);
  return root;
}

const status = (root) =>
  execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" });

describe("marking the build output (ADR-0703)", () => {
  it("tags a package's ignored dist, so a finished worktree may go", async () => {
    const root = await repository();
    await put(root, "packages/a/dist/index.js");
    expect(await markPackageOutput(resolve(root, "packages/a"))).toBe(true);
    expect(await readFile(resolve(root, "packages/a/dist/CACHEDIR.TAG"), "utf8")).toMatch(
      new RegExp(`^${SIGNATURE}\n`, "u"),
    );
    expect(await markPackageOutput(resolve(root, "packages/a"))).toBe(false);
  });

  it("leaves a dist Git tracks, and a package that built nothing", async () => {
    const root = await repository();
    const before = status(root);
    expect(await markPackageOutput(resolve(root, "fixtures/b"))).toBe(false);
    expect(await markPackageOutput(resolve(root, "packages/a"))).toBe(false);
    expect(status(root)).toBe(before);
  });

  it("runs last in every workspace package's build, after anything that empties dist", async () => {
    const manifests = execFileSync(
      "git",
      ["-C", REPOSITORY, "ls-files", "--", "apps/*/package.json", "packages/*/package.json"],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter((path) => path !== "");
    const builds = await Promise.all(
      manifests.map(async (path) => {
        const { scripts } = JSON.parse(await readFile(resolve(REPOSITORY, path), "utf8"));
        return [path, scripts?.build];
      }),
    );
    const unmarked = builds.filter(
      ([, build]) => build !== undefined && !build.endsWith(` && ${MARK}`),
    );
    expect(unmarked).toEqual([]);
  });
});
