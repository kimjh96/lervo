import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  git("clean", "--quiet", "-fd");
  mkdirSync(dirname(resolve(root, path)), { recursive: true });
  writeFileSync(resolve(root, path), "prepared\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "prepared");
  return git("rev-parse", "source");
}

const cliCheck = 'release_preparation_verify "$2" "$2"';
const adeCheck = 'ade_preparation_verify "$2"';
const adeReport = (pending, diagnostics = []) =>
  JSON.stringify({ valid: diagnostics.length === 0, pending, diagnostics }, null, 2);

/**
 * Runs a check as the release scripts do. `failing` names a Git command that cannot answer, and
 * `report` is what the stubbed pnpm check prints.
 */
function verify(source, { check = cliCheck, failing = "none", report = "", pnpmStatus = 0 } = {}) {
  const script = `set -euo pipefail
    source "$1"
    pnpm() { printf %s "\${REPORT}"; return "\${PNPM_STATUS}"; }
    git() { if [ "$1" = "\${FAILING}" ]; then return 128; fi; command git "$@"; }
    ${check}
    echo passed`;
  const { status, stdout, stderr } = spawnSync("bash", ["-c", script, "verify", library, source], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, FAILING: failing, REPORT: report, PNPM_STATUS: String(pnpmStatus) },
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
  expect(verify(source, { failing: "diff" })).toEqual({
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
  expect(verify(source, { failing: "status" })).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(/^release_preparation_status_unreadable: Git could not .+/u),
  });
});

const verifyAde = (source, options) =>
  verify(source, { check: adeCheck, report: adeReport(0), ...options });

it.each(["apps/ade/Cargo.lock", ".changes/ade/current-release.md", ".changes/ade/relint_a.yaml"])(
  "passes an ADE preparation that changed only %s",
  (path) => {
    expect(verifyAde(prepare(path))).toEqual({ status: 0, stdout: "passed", stderr: "" });
  },
);

it.each(["apps/ade/src/main.tsx", "pnpm-lock.yaml", ".changes/relint_a.yaml"])(
  "refuses an ADE preparation that changed %s",
  (path) => {
    const { status, stderr } = verifyAde(prepare(path));
    expect(status).toBe(1);
    expect(stderr).toMatch(/^release_preparation_path_unexpected: .+ Land that change .+/u);
    expect(stderr).toContain(path);
  },
);

it("refuses an ADE preparation whose source commit or index Git cannot read", () => {
  const source = prepare("apps/ade/src/main.tsx");
  const missing = verifyAde("0".repeat(40));
  expect(missing).toMatchObject({ status: 1, stdout: "" });
  expect(missing.stderr).toMatch(/release_preparation_paths_unreadable: 0{40}: Git could not .+/u);
  expect(verifyAde(source, { failing: "diff" }).stderr).toMatch(
    /^release_preparation_paths_unreadable: /u,
  );

  const prepared = prepare("apps/ade/Cargo.lock");
  const index = resolve(root, ".git/index");
  const intact = readFileSync(index);
  writeFileSync(index, "broken");
  const broken = verifyAde(prepared);
  writeFileSync(index, intact);
  expect(broken).toMatchObject({ status: 1, stdout: "" });
  expect(broken.stderr).toMatch(/release_preparation_status_unreadable: Git could not .+/u);
});

it("refuses an ADE preparation whose files disagree or whose intent is left", () => {
  const source = prepare("apps/ade/Cargo.lock");
  expect(
    verifyAde(source, {
      report: adeReport(0, ["ade_version_mismatch: apps/ade/Cargo.toml"]),
      pnpmStatus: 1,
    }),
  ).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(
      /^ade_release_check_failed: .+\n[^]+ade_version_mismatch: apps\/ade\/Cargo\.toml/u,
    ),
  });
  expect(verifyAde(source, { report: adeReport(10) })).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(/^ade_release_intent_pending: .+\n[^]+"pending": 10,/u),
  });
});
