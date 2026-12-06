import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

import { trackedPackages } from "../lib/tracked-packages.mjs";
import { workspaceCommitScopes } from "../lib/workspace-commit-scopes.mjs";

/** The temporary folders a test made, removed after each test. */
const made = [];

afterEach(async () => {
  await Promise.all(made.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A temporary folder named from `prefix`, removed after the test. */
async function temporary(prefix) {
  const root = await mkdtemp(resolve(tmpdir(), prefix));
  made.push(root);
  return root;
}

/** A checkout with one tracked package and the folder a removed package left behind. */
async function checkout() {
  const root = await temporary("lervo-tracked-packages-");
  await mkdir(resolve(root, "packages/kept"), { recursive: true });
  await mkdir(resolve(root, "packages/removed/node_modules"), { recursive: true });
  await mkdir(resolve(root, "packages/removed/dist"), { recursive: true });
  await writeFile(resolve(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
  await writeFile(resolve(root, "packages/kept/package.json"), '{"name":"@lervo/kept"}\n');
  await writeFile(resolve(root, "packages/removed/dist/index.js"), "\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "pnpm-workspace.yaml", "packages/kept/package.json"], { cwd: root });
  return root;
}

describe("tracked workspace packages", () => {
  it("counts only folders whose manifest Git tracks, not one a removed package left", async () => {
    const root = await checkout();
    assert.deepEqual([...trackedPackages(root, ["packages"])], ["packages/kept"]);
    assert.deepEqual(workspaceCommitScopes(root), ["kept"]);
  });

  it("counts every folder outside a Git checkout", async () => {
    const root = await temporary("lervo-untracked-packages-");
    assert.equal(trackedPackages(root, ["packages"]), null);
  });
});
