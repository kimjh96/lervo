import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

const library = resolve(import.meta.dirname, "../lib/release-preparation-commit.sh");
const root = mkdtempSync(resolve(tmpdir(), "lervo-release-verify-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

/** Commits `path` on top of the source and returns the source's commit. */
function prepare(path) {
  git("reset", "--quiet", "--hard", "source");
  mkdirSync(dirname(resolve(root, path)), { recursive: true });
  writeFileSync(resolve(root, path), "prepared\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "prepared");
  return git("rev-parse", "source");
}

/** Runs the check as the release scripts do. `failing` names a Git command that cannot answer. */
function verify(source, failing = "none") {
  const script = `set -euo pipefail
    source "$1"
    pnpm() { :; }
    git() { if [ "$1" = "\${FAILING}" ]; then return 128; fi; command git "$@"; }
    release_preparation_verify "$2" "$2"
    echo passed`;
  const { status, stdout, stderr } = spawnSync("bash", ["-c", script, "verify", library, source], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, FAILING: failing },
  });
  return { status, stdout: stdout.trim(), stderr: stderr.trim() };
}

beforeAll(() => {
  git("init", "--quiet");
  git("commit", "--quiet", "--allow-empty", "-m", "source");
  git("tag", "source");
});

it.each(["pnpm-lock.yaml", "apps/cli/package.json", ".changes/relint_a.yaml"])(
  "passes a preparation that changed only %s",
  (path) => {
    expect(verify(prepare(path))).toEqual({ status: 0, stdout: "passed", stderr: "" });
  },
);

it("refuses a path no release owns", () => {
  expect(verify(prepare("packages/core/src/x.ts"))).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(
      /^release_preparation_path_unexpected: packages\/core\/src\/x\.ts: .+ Land that change .+/u,
    ),
  });
});

it("refuses when Git cannot say which paths changed", () => {
  const source = prepare("packages/core/src/x.ts");
  expect(verify(source, "diff")).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(
      new RegExp(`^release_preparation_paths_unreadable: ${source}: Git could not .+`, "u"),
    ),
  });
});

it("refuses a worktree with uncommitted files, and one whose state Git cannot read", () => {
  const source = prepare("pnpm-lock.yaml");
  writeFileSync(resolve(root, "left.txt"), "left\n");
  expect(verify(source).stderr).toMatch(
    /^release_preparation_uncommitted: .+ Commit or remove them\.\n\?\? left\.txt$/u,
  );
  expect(verify(source, "status")).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(/^release_preparation_status_unreadable: Git could not .+/u),
  });
});
