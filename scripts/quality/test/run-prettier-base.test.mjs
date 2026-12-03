// `run-prettier.mjs --check --base` (ADR-0704): only what changed since the base, and any path the
// frozen list stopped listing, is checked; a change to the format itself checks every file.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

const script = resolve(import.meta.dirname, "../run-prettier.mjs");
const roots = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true }))));

const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...identity },
  }).trim();

const UNFORMATTED = "#   Title\n";
const frozen = (paths) =>
  [
    "# lervo:begin knowledge-format-frozen schema=2",
    ...paths.map((path) => `/${path}`),
    "# lervo:end knowledge-format-frozen",
    "",
  ].join("\n");

/** A repository whose base lists `frozen.md` as frozen and holds an unformatted `old.md`. */
async function repository() {
  const root = await mkdtemp(join(tmpdir(), "run-prettier-base-"));
  roots.push(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
  await writeFile(
    join(root, ".lervo/knowledge/policy.yaml"),
    "schemaVersion: 1\nknowledge:\n  authority: store\n",
  );
  await writeFile(join(root, ".prettierrc.json"), "{}\n");
  await writeFile(join(root, ".prettierignore"), frozen(["frozen.md"]));
  await writeFile(join(root, "frozen.md"), UNFORMATTED);
  await writeFile(join(root, "old.md"), UNFORMATTED);
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "seed");
  return { root, base: git(root, "rev-parse", "HEAD") };
}

async function change(root, files) {
  for (const [path, content] of Object.entries(files)) await writeFile(join(root, path), content);
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "change");
}

const check = (root, base) =>
  spawnSync(process.execPath, [script, "--check", "--base", base], { cwd: root, encoding: "utf8" });

describe("Prettier checked against a base", () => {
  it("checks only the changed files", async () => {
    const { root, base } = await repository();
    await change(root, { "new.md": "# New\n" });
    const result = check(root, base);
    assert.equal(result.status, 0, result.stderr);
  });

  it("checks a path the frozen list stopped listing, though its bytes did not change", async () => {
    const { root, base } = await repository();
    await change(root, { ".prettierignore": frozen([]) });
    const result = check(root, base);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /frozen\.md/u);
    assert.doesNotMatch(result.stderr, /old\.md/u);
  });

  it("checks every file when the format itself changed", async () => {
    const { root, base } = await repository();
    await change(root, { ".prettierrc.json": '{ "printWidth": 100 }\n' });
    const result = check(root, base);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /old\.md/u);
  });
});
