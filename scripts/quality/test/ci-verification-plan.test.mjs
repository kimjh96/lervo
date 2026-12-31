import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { adeVerdictInputs, adeVerificationRequired } from "../lib/ci-ade-scope.mjs";
import { classifyCiChanges } from "../lib/ci-change-classification.mjs";
import { aggregateCiVerification } from "../lib/ci-verification-result.mjs";
import { gitPort, writeMainRed } from "../lib/main-red-marker.mjs";
import { createCiVerificationPlan } from "../lib/ci-verification-plan.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

describe("CI admission", () => {
  it("admits only explicit documentation paths and forces full manual verification", () => {
    expect(classifyCiChanges(["docs/architecture/system.md"]).coverage).toBe("documentation_only");
    expect(classifyCiChanges(["docs/architecture/system.md"], true).coverage).toBe("full");
    for (const path of [
      "README.md",
      "apps/cli/README.md",
      "docs/fixtures/input.md",
      "docs/../package.json",
      "docs/specs/data.json",
      "pnpm-lock.yaml",
      ".github/workflows/check.yml",
      "apps/cli/src/main.ts",
    ])
      expect(classifyCiChanges(["docs/a.md", path]).coverage).toBe("full");
    for (const unknown of [null, [], Array(20_001).fill("docs/a.md")])
      expect(classifyCiChanges(unknown).coverage).toBe("full");
  });

  it("observes both sides of renames and refuses moved dispatch revisions", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-plan-"));
    roots.push(root);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet");
    git("config", "user.name", "CI Fixture");
    git("config", "user.email", "ci@lervo.invalid");
    await writeFile(resolve(root, "runtime.md"), "runtime input\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "fixture: initial");
    const base = git("rev-parse", "HEAD");
    expect(
      createCiVerificationPlan({
        repositoryRoot: root,
        event: { eventName: "workflow_dispatch" },
      }),
    ).toMatchObject({ coverage: "full", baseRevision: "0".repeat(40) });
    expect(() =>
      createCiVerificationPlan({
        repositoryRoot: root,
        event: { eventName: "workflow_dispatch", inputs: { base_sha: base } },
      }),
    ).toThrow("ci_base_revision_invalid");
    await mkdir(resolve(root, "docs"));
    git("mv", "runtime.md", "docs/runtime.md");
    git("commit", "--quiet", "-m", "docs: move");
    const plan = createCiVerificationPlan({
      repositoryRoot: root,
      event: { eventName: "push", before: base },
    });
    expect(plan.coverage).toBe("full");
    expect(plan.changedPathCount).toBe(2);
    expect(() =>
      createCiVerificationPlan({
        repositoryRoot: root,
        event: { eventName: "workflow_dispatch" },
        expectedRevision: base,
      }),
    ).toThrow("ci_revision_mismatch");
    const missing = "a".repeat(40);
    expect(
      createCiVerificationPlan({
        repositoryRoot: root,
        event: { eventName: "push", before: missing },
      }),
    ).toMatchObject({ coverage: "full", baseRevision: missing });
    expect(() =>
      createCiVerificationPlan({
        repositoryRoot: root,
        event: {
          eventName: "workflow_dispatch",
          inputs: { base_sha: `${base}\ncoverage=documentation_only` },
        },
      }),
    ).toThrow("ci_base_revision_invalid");
  });

  it("runs full tests for a pull request that adds release intent", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-pending-"));
    roots.push(root);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet", "--initial-branch", "main");
    git("config", "user.name", "CI Fixture");
    git("config", "user.email", "ci@lervo.invalid");
    await mkdir(resolve(root, ".changes"));
    await writeFile(resolve(root, ".changes/config.json"), "{}\n");
    await writeFile(resolve(root, "main.ts"), "export const value = 1;\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "fixture: initial");
    // A pull_request checkout is the merge of the head into the current base branch.
    const pullRequest = async (branch, files) => {
      git("checkout", "--quiet", "-b", branch, "main");
      for (const [path, content] of Object.entries(files))
        await writeFile(resolve(root, path), content);
      git("add", ".");
      git("commit", "--quiet", "-m", `fix: ${branch}`);
      const head = git("rev-parse", "HEAD");
      git("checkout", "--quiet", "--detach", "main");
      git("merge", "--quiet", "--no-ff", "-m", `merge ${branch}`, head);
      const base = git("rev-parse", "HEAD^1");
      return createCiVerificationPlan({
        repositoryRoot: root,
        event: {
          eventName: "pull_request",
          pull_request: { base: { sha: base }, head: { sha: head, ref: branch } },
        },
      });
    };
    const intent = ".changes/relint_0123456789abcdef01234567.yaml";
    // A root path is outside every unit, so the pull request runs the whole suite (ADR-0725).
    expect(await pullRequest("code", { "main.ts": "export const value = 2;\n" })).toMatchObject({
      coverage: "full",
      testSelection: "full",
      testUnits: "[]",
      testSelectionReason: "path_outside_units",
    });
    // ADR-0690: adding release intent no longer defers tests. #812 and #822 both broke main after
    // their pull request runs skipped the shards this way.
    expect(
      await pullRequest("intent", {
        "main.ts": "export const value = 3;\n",
        [intent]: '"schemaVersion": 1\n',
      }),
    ).toMatchObject({ coverage: "full", reason: "code_or_unknown_path" });
    // ADR-1162: a landing whose tree still holds intents installs the packed CLI all the same.
    expect(
      await pullRequest("landing/1-intent", {
        "main.ts": "export const value = 5;\n",
        [intent]: '"schemaVersion": 1\n',
      }),
    ).toMatchObject({ coverage: "full", distribution: "true" });
    expect(
      await pullRequest("intent-only", {
        ".changes/relint_76543210fedcba9876543210.yaml": '"schemaVersion": 1\n',
      }),
    ).toMatchObject({
      coverage: "full",
      // Intent alone runs the release tooling's tests; main's full run covers the rest.
      testSelection: "affected",
      testUnits: JSON.stringify(["scripts/quality", "scripts/release"]),
    });
    // ADR-1183: a run that verifies the ADE runs the ADE's own tests in its shards, whatever the
    // change reaches, since its "ADE checks" job no longer runs them.
    await mkdir(resolve(root, ".changes/ade"));
    expect(
      await pullRequest("ade-intent-only", {
        ".changes/ade/relint_76543210fedcba9876543210.yaml": '"schemaVersion": 1\n',
      }),
    ).toMatchObject({
      coverage: "full",
      ade: "true",
      testSelection: "affected",
      testUnits: JSON.stringify([
        ...["apps/ade", "packages/design-tokens", "packages/ui"],
        ...["scripts/quality", "scripts/release"],
      ]),
    });
    // An intent already waiting on the base belongs to the base, not to a later pull request.
    git("checkout", "--quiet", "main");
    await writeFile(resolve(root, intent), '"schemaVersion": 1\n');
    git("add", ".");
    git("commit", "--quiet", "-m", "fix: unprepared intent on main");
    expect(await pullRequest("later", { "main.ts": "export const value = 4;\n" })).toMatchObject({
      coverage: "full",
    });
    const before = git("rev-parse", "main^");
    for (const eventName of ["push", "workflow_dispatch"])
      expect(
        createCiVerificationPlan({
          repositoryRoot: root,
          event: { eventName, before, inputs: {} },
        }),
      ).toMatchObject({ coverage: "full", distribution: "true" });
  });

  it("scopes a pull request by its own changes on the base its merge verifies", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-plan-"));
    roots.push(root);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet", "--initial-branch", "main");
    git("config", "user.name", "CI Fixture");
    git("config", "user.email", "ci@lervo.invalid");
    git("config", "commit.gpgsign", "false");
    const write = async (path, content) => {
      await mkdir(resolve(root, path, ".."), { recursive: true });
      await writeFile(resolve(root, path), content);
      git("add", "-A");
    };
    await write("docs/start.md", "# Start\n");
    git("commit", "--quiet", "-m", "fixture: initial");
    const recorded = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "-b", "feature");
    await write("docs/feature.md", "# Feature\n");
    git("commit", "--quiet", "-m", "docs: feature");
    const head = git("rev-parse", "HEAD");
    // Main moves on with code after the pull request's recorded base.
    git("checkout", "--quiet", "main");
    await write("packages/core/src/later.ts", "export const later = true;\n");
    git("commit", "--quiet", "-m", "feat: later");
    const tested = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "--detach", tested);
    git("merge", "--quiet", "--no-ff", "-m", "merge feature", head);
    const plan = (ref) =>
      createCiVerificationPlan({
        repositoryRoot: root,
        event: {
          eventName: "pull_request",
          pull_request: { base: { sha: recorded }, head: { sha: head, ref } },
        },
      });
    // recorded..merge would include main's later code; the merge's first parent does not.
    expect(plan("feature")).toMatchObject({
      coverage: "documentation_only",
      baseRevision: tested,
      changedPathCount: 1,
      ade: "false",
    });
    // Documentation alone needs no distribution, even where the pass reaches main (ADR-1162).
    expect(plan("landing/1-docs")).toMatchObject({ distribution: "false" });
  });
});

describe("release metadata verification", () => {
  async function released() {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-metadata-"));
    roots.push(root);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet");
    git("config", "user.name", "CI Fixture");
    git("config", "user.email", "ci@lervo.invalid");
    const commit = async (files) => {
      for (const [path, content] of Object.entries(files)) {
        await mkdir(resolve(root, path, ".."), { recursive: true });
        await writeFile(resolve(root, path), content);
      }
      git("add", "-A");
      git("commit", "--quiet", "-m", "fixture: change");
      return git("rev-parse", "HEAD");
    };
    const release = await commit({
      "apps/cli/package.json": '{"name":"@lervo/cli","version":"0.1.0"}\n',
      "apps/cli/src/main.ts": "export {};\n",
      "apps/cli/release-artifact-manifest.json": "{}\n",
      "apps/cli/release-sbom.cdx.json": "{}\n",
    });
    git("tag", "-a", "v0.1.0", "-m", "Release @lervo/cli v0.1.0");
    const plan = (event) =>
      createCiVerificationPlan({ repositoryRoot: root, event }).releaseMetadata;
    return { root, git, commit, release, plan };
  }

  it("generates the metadata for a change under an already released version", async () => {
    const f = await released();
    await f.commit({ "apps/cli/src/main.ts": "export const changed = true;\n" });
    expect(f.plan({ eventName: "pull_request", pull_request: { base: { sha: f.release } } })).toBe(
      "generated",
    );
    expect(f.plan({ eventName: "push", before: f.release })).toBe("generated");
    expect(f.plan({ eventName: "schedule" })).toBe("generated");
  });

  it("requires exact committed metadata for an unreleased version or an edit to the files", async () => {
    const f = await released();
    const edited = await f.commit({ "apps/cli/release-sbom.cdx.json": '{"edited":true}\n' });
    expect(f.plan({ eventName: "push", before: f.release })).toBe("exact");
    await f.commit({ "apps/cli/src/main.ts": "export const changed = true;\n" });
    expect(f.plan({ eventName: "push", before: edited })).toBe("generated");
    const prepared = await f.commit({
      "apps/cli/package.json": '{"name":"@lervo/cli","version":"0.1.1"}\n',
    });
    expect(f.plan({ eventName: "workflow_dispatch", inputs: { base_sha: f.release } })).toBe(
      "exact",
    );
    await f.commit({ "apps/cli/src/main.ts": "export const later = true;\n" });
    // Merged after a release but before its tag: the tag would name this tree.
    expect(f.plan({ eventName: "push", before: prepared })).toBe("exact");
    f.git("tag", "-a", "v0.1.1", "-m", "Release @lervo/cli v0.1.1");
    expect(f.plan({ eventName: "push", before: prepared })).toBe("generated");
  });

  it("generates the metadata for an unprepared pull request before the release tag", async () => {
    const f = await released();
    const prepared = await f.commit({
      "apps/cli/package.json": '{"name":"@lervo/cli","version":"0.1.1"}\n',
    });
    const head = await f.commit({ "apps/cli/src/main.ts": "export const later = true;\n" });
    const pullRequest = (base, sha = head, ref = "feature") => ({
      eventName: "pull_request",
      pull_request: { base: { sha: base }, head: { sha, ref } },
    });
    // No tag names a pull request merge commit, so its build need not match main's metadata.
    expect(f.plan(pullRequest(prepared))).toBe("generated");
    // Main's own run and a dispatched run may still be tagged, so they stay exact.
    expect(f.plan({ eventName: "push", before: prepared })).toBe("exact");
    expect(f.plan({ eventName: "workflow_dispatch", inputs: { base_sha: prepared } })).toBe(
      "exact",
    );
    // A pull request that changes the CLI version is a prepared release head.
    expect(f.plan(pullRequest(f.release))).toBe("exact");
    expect(f.plan(pullRequest(prepared, head, "lervo/release-cli"))).toBe("exact");
    for (const unknownHead of [null, "c".repeat(40)])
      expect(f.plan(pullRequest(prepared, unknownHead))).toBe("exact");
    expect(f.plan({ eventName: "pull_request", pull_request: { head: { sha: head } } })).toBe(
      "exact",
    );
    f.git("tag", "-a", "v0.1.1", "-m", "Release @lervo/cli v0.1.1");
    expect(f.plan(pullRequest(prepared))).toBe("generated");
    expect(f.plan({ eventName: "push", before: prepared })).toBe("generated");
  });

  it("keeps exact metadata for a pull request that edits it or carries a release commit", async () => {
    const f = await released();
    const prepared = await f.commit({
      "apps/cli/package.json": '{"name":"@lervo/cli","version":"0.1.1"}\n',
    });
    const pullRequest = (sha) => ({
      eventName: "pull_request",
      pull_request: { base: { sha: prepared }, head: { sha, ref: "feature" } },
    });
    await writeFile(resolve(f.root, "apps/cli/src/main.ts"), "export const again = true;\n");
    f.git("add", "-A");
    f.git(
      "-c",
      "user.name=lervo-release[bot]",
      "commit",
      "--quiet",
      "-m",
      "chore(cli): prepare release",
    );
    expect(f.plan(pullRequest(f.git("rev-parse", "HEAD")))).toBe("exact");
    const edited = await f.commit({ "apps/cli/release-artifact-manifest.json": '{"a":1}\n' });
    expect(f.plan(pullRequest(edited))).toBe("exact");
  });

  it("judges a stale-base pull request by its own changes on current main", async () => {
    const f = await released();
    f.git("branch", "-M", "main");
    f.git("checkout", "--quiet", "-b", "feature");
    const head = await f.commit({ "apps/cli/src/main.ts": "export const feature = true;\n" });
    f.git("checkout", "--quiet", "main");
    // A release merge lands after the pull request's recorded base and is tagged.
    const prepared = await f.commit({
      "apps/cli/package.json": '{"name":"@lervo/cli","version":"0.1.1"}\n',
      "apps/cli/release-artifact-manifest.json": '{"version":"0.1.1"}\n',
    });
    f.git("tag", "-a", "v0.1.1", "-m", "Release @lervo/cli v0.1.1");
    // The pull_request checkout merges the head into current main.
    f.git("checkout", "--quiet", "--detach", prepared);
    f.git("merge", "--quiet", "--no-ff", "-m", "merge feature", head);
    const event = (base) => ({
      eventName: "pull_request",
      pull_request: { base: { sha: base }, head: { sha: head, ref: "feature" } },
    });
    // base..merge would include the release merge's manifest edit; the pull request's own diff
    // against current main does not (pli_73fbf0b7).
    expect(f.plan(event(f.release))).toBe("generated");
    expect(f.plan(event(prepared))).toBe("generated");
    // A pull request that itself edits the files stays exact.
    f.git("checkout", "--quiet", "feature");
    const editing = await f.commit({ "apps/cli/release-sbom.cdx.json": '{"edited":true}\n' });
    f.git("checkout", "--quiet", "--detach", prepared);
    f.git("merge", "--quiet", "--no-ff", "-m", "merge feature", editing);
    expect(
      f.plan({
        eventName: "pull_request",
        pull_request: { base: { sha: f.release }, head: { sha: editing, ref: "feature" } },
      }),
    ).toBe("exact");
  });

  it("generates the metadata for a tagged release merge after main moved", async () => {
    // v0.97.0: the candidate was tagged, three pull requests merged, then the candidate merged.
    const f = await released();
    f.git("branch", "-M", "main");
    f.git("checkout", "--quiet", "-b", "lervo/release-cli");
    const prepared = await f.commit({
      "apps/cli/package.json": '{"name":"@lervo/cli","version":"0.1.1"}\n',
      "apps/cli/release-artifact-manifest.json": '{"version":"0.1.1"}\n',
      "apps/cli/release-sbom.cdx.json": '{"version":"0.1.1"}\n',
    });
    f.git("checkout", "--quiet", "main");
    const moved = await f.commit({ "apps/cli/src/main.ts": "export const moved = true;\n" });
    f.git("merge", "--quiet", "--no-ff", "-m", "merge release", prepared);
    const push = { eventName: "push", before: moved };
    // Untagged, the merge tree is a candidate a tag could still name.
    expect(f.plan(push)).toBe("exact");
    f.git("tag", "-a", "v0.1.1", "-m", "Release @lervo/cli v0.1.1", prepared);
    expect(f.plan(push)).toBe("generated");
    // A pull request run of the same candidate on moved main is judged the same way.
    expect(
      f.plan({
        eventName: "pull_request",
        pull_request: { base: { sha: moved }, head: { sha: prepared, ref: "lervo/release-cli" } },
      }),
    ).toBe("generated");
    // Files that differ from the tagged bytes are an edit, not the tagged release.
    const merged = f.git("rev-parse", "HEAD");
    await f.commit({ "apps/cli/release-sbom.cdx.json": '{"edited":true}\n' });
    expect(f.plan({ eventName: "push", before: merged })).toBe("exact");
  });

  it("selects exact verification whenever the change, version, or tag is unknown", async () => {
    const f = await released();
    await f.commit({ "apps/cli/src/main.ts": "export const changed = true;\n" });
    expect(f.plan({ eventName: "push", before: "a".repeat(40) })).toBe("exact");
    f.git("tag", "-d", "v0.1.0");
    f.git("tag", "v0.1.0");
    expect(f.plan({ eventName: "push", before: f.release })).toBe("generated");
    f.git("tag", "-d", "v0.1.0");
    expect(f.plan({ eventName: "push", before: f.release })).toBe("exact");
    await f.commit({ "apps/cli/package.json": '{"name":"@lervo/cli","version":"next"}\n' });
    f.git("tag", "vnext");
    expect(f.plan({ eventName: "push", before: f.release })).toBe("exact");
  });
});

describe("a main push after dropped pushes (ADR-1044)", () => {
  /** A documentation push on a code push that never ran, both after the last pass. */
  async function pushed() {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-main-push-"));
    roots.push(root);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet");
    git("config", "user.name", "CI Fixture");
    git("config", "user.email", "ci@lervo.invalid");
    const commit = async (path, content) => {
      await mkdir(resolve(root, path, ".."), { recursive: true });
      await writeFile(resolve(root, path), content);
      git("add", "-A");
      git("commit", "--quiet", "-m", "fixture: change");
      return git("rev-parse", "HEAD");
    };
    await commit("apps/cli/package.json", '{"name":"@lervo/cli","version":"0.1.0"}\n');
    git("tag", "-a", "v0.1.0", "-m", "Release @lervo/cli v0.1.0");
    const passed = await commit("docs/a.md", "a\n");
    const dropped = await commit("apps/cli/src/main.ts", "export {};\n");
    const head = await commit("docs/b.md", "b\n");
    const plan = (mainPassedPush, before = dropped) =>
      createCiVerificationPlan({
        repositoryRoot: root,
        event: { eventName: "push", before, after: head },
        ...(mainPassedPush === undefined ? {} : { mainPassedPush }),
      });
    return { passed, dropped, plan };
  }

  it("verifies the dropped push's code with the documentation push that follows it", async () => {
    const { passed, dropped, plan } = await pushed();
    expect(plan(undefined)).toMatchObject({
      coverage: "documentation_only",
      baseRevision: dropped,
    });
    expect(plan({ status: "read", base: passed })).toMatchObject({
      coverage: "full",
      baseRevision: passed,
      changedPathCount: 2,
    });
    // A pass right before this push leaves only the documentation to verify.
    expect(plan({ status: "read", base: dropped })).toMatchObject({
      coverage: "documentation_only",
      changedPathCount: 1,
    });
  });

  it("verifies everything when no earlier pass is known, without asking for release bytes", async () => {
    const { dropped, plan } = await pushed();
    for (const unknown of [
      { status: "none" },
      { status: "unread", detail: "refused" },
      // A pass this checkout lacks cannot bound the change either.
      { status: "read", base: "a".repeat(40) },
    ]) {
      const answer = plan(unknown);
      expect(answer, unknown.status).toMatchObject({
        coverage: "full",
        releaseMetadata: "generated",
      });
      expect(answer.baseRevision).toBe(unknown.base ?? dropped);
    }
    // Neither range is readable, so the release files may have changed.
    expect(plan({ status: "none" }, "b".repeat(40)).releaseMetadata).toBe("exact");
  });
});

it("asks a landed push for no ADE job, though its change reaches the ADE (ADR-1187)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-landed-"));
  roots.push(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch", "main");
  git("config", "user.name", "CI Fixture");
  git("config", "user.email", "ci@lervo.invalid");
  const commit = async (file, text) => {
    await mkdir(resolve(root, dirname(file)), { recursive: true });
    await writeFile(resolve(root, file), text);
    git("add", ".");
    git("commit", "--quiet", "-m", `fixture: ${file}`);
    return git("rev-parse", "HEAD");
  };
  const before = await commit("package.json", "{}\n");
  await commit("apps/ade/package.json", '{"name":"@lervo/ade"}\n');
  const event = { eventName: "push", ref: "refs/heads/main", before };
  const planOf = (landedPush) =>
    createCiVerificationPlan({ repositoryRoot: root, event, landedPush });
  expect(planOf({ status: "landed", run: 41 })).toMatchObject({ coverage: "landed", ade: "false" });
  expect(planOf({ status: "whole", reason: "tree_not_landed", forced: false }).ade).toBe("true");
});

describe("what a probe of the main guard runs (ADR-1187)", () => {
  const FAILED = "apps/cli/test/red.test.ts";

  /** A `main` with one commit that has `FAILED`, marked red, and the plan of a probe of it. */
  async function probed(marker, ref = "refs/heads/lervo/main-guard/probe-abc") {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-probe-"));
    roots.push(root);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet", "--initial-branch", "main");
    git("config", "user.name", "CI Fixture");
    git("config", "user.email", "ci@lervo.invalid");
    await mkdir(resolve(root, "apps/cli/test"), { recursive: true });
    await writeFile(resolve(root, "package.json"), "{}\n");
    await writeFile(resolve(root, "apps/cli/package.json"), '{"name":"@lervo/cli"}\n');
    git("add", ".");
    git("commit", "--quiet", "-m", "fixture: before the test");
    await writeFile(resolve(root, FAILED), "it();\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "fixture: the test");
    git("init", "--quiet", "--bare", resolve(root, ".git/remote.git"));
    git("remote", "add", "origin", resolve(root, ".git/remote.git"));
    const red = {
      schemaVersion: 1,
      redCommit: git("rev-parse", "HEAD"),
      failedJobs: ["Tests (shard 1/6)"],
      failedFiles: [FAILED],
      selectFull: false,
      ...marker,
    };
    writeMainRed(gitPort(root), red, null);
    return createCiVerificationPlan({
      repositoryRoot: root,
      event: { eventName: "workflow_dispatch", ref },
    });
  }

  it("runs only the files that failed on main, and no other check of the product", async () => {
    expect(await probed({})).toMatchObject({
      coverage: "full",
      testSelection: "affected",
      testUnits: JSON.stringify([FAILED]),
      testSelectionReason: "main_guard_probe",
      distribution: "false",
      ade: "false",
    });
  });

  it("runs the whole suite when no file of the commit stands for the failure", async () => {
    for (const marker of [
      { selectFull: true },
      { failedFiles: [] },
      { failedFiles: ["apps/cli/test/later.test.ts"] },
    ])
      expect((await probed(marker)).testSelection, JSON.stringify(marker)).toBe("full");
    // Any other dispatched run, such as a release candidate's, verifies everything.
    expect((await probed({}, "refs/heads/lervo/release-cli")).testSelection).toBe("full");
  });
});

describe("aggregate verification", () => {
  const complete = {
    coverage: "full",
    plan: "success",
    quality: "success",
    build: "success",
    tests: "success",
    distribution: "success",
    distributionRequired: true,
    ade: "skipped",
    adeBrowser: "skipped",
    adeRequired: false,
  };
  it("requires every required job and treats cancellation or unknown as failure", () => {
    expect(aggregateCiVerification(complete)).toBe("passed");
    for (const job of ["plan", "quality", "build", "tests", "distribution"])
      for (const result of ["failure", "cancelled", "skipped", "unknown"])
        expect(aggregateCiVerification({ ...complete, [job]: result })).toBe("failed");
    expect(aggregateCiVerification({ ...complete, coverage: undefined })).toBe("failed");
  });
  it("passes a push that took its landing's pass on its own quality job (ADR-1187)", () => {
    const skipped = { build: "skipped", tests: "skipped", distribution: "skipped" };
    const landed = { ...complete, ...skipped, coverage: "landed", distributionRequired: false };
    expect(aggregateCiVerification(landed)).toBe("passed");
    for (const job of ["plan", "quality", "build", "tests", "distribution", "ade"])
      for (const result of ["failure", "cancelled", "unknown"])
        expect(aggregateCiVerification({ ...landed, [job]: result }), job).toBe("failed");
  });
  it("carries the ADE jobs' verdict whenever the plan asks for them (ADR-0800)", () => {
    const ade = { ...complete, ade: "success", adeBrowser: "success", adeRequired: true };
    expect(aggregateCiVerification(ade)).toBe("passed");
    for (const job of ["ade", "adeBrowser"])
      for (const result of ["failure", "cancelled", "skipped", undefined]) {
        expect(aggregateCiVerification({ ...ade, [job]: result })).toBe("failed");
        // A job the plan did not ask for that still ran is no ADE verdict either.
        if (result !== "skipped")
          expect(aggregateCiVerification({ ...complete, [job]: result ?? "success" })).toBe(
            "failed",
          );
      }
    // A plan that names no ADE decision cannot pass.
    for (const adeRequired of [undefined, "true"])
      expect(aggregateCiVerification({ ...ade, adeRequired })).toBe("failed");
  });
  it("asks for the ADE jobs when a change reaches the ADE, a root input, or the workflow", () => {
    const required = (eventName, paths) => adeVerificationRequired({ eventName, paths });
    for (const path of [
      "apps/ade/scripts/check-motion.mjs",
      "apps/ade/src/features/x.tsx",
      ".changes/ade/relint_x.yaml",
      "packages/session-host-contract/src/x.ts",
      "packages/design-tokens/tokens.json",
      "packages/ui/src/Sheet/Sheet.tsx",
      "packages/catalog/src/Catalog/Catalog.tsx",
      // The "ADE checks" job runs the ADE release checker, which imports the release modules.
      "scripts/release/commands/check-ade-release.mjs",
      "scripts/release/lib/release-intent.mjs",
      // The ADE tests check the code against the motion table, and the build runs the marker.
      "docs/specifications/execution/product-surfaces/ade-motion.md",
      "scripts/distribution/compile.mjs",
      "scripts/distribution/mark-build-output.mjs",
      ".github/workflows/code-quality.yml",
      "pnpm-lock.yaml",
      "package.json",
    ])
      expect(required("pull_request", ["docs/x.md", path]), path).toBe(true);
    for (const path of [
      "packages/core/src/x.ts",
      "docs/specifications/execution/terminal-hooks.md",
      "scripts/distribution/check-built-cli.mjs",
      "README.md",
      ".changes/relint_x.yaml",
      ".github/workflows/release.yml",
      "scripts/release/commands/create-release-intent.mjs",
      "scripts/release/lib/nested/x.mjs",
    ])
      expect(required("push", [path]), path).toBe(false);
    expect(required("pull_request", null)).toBe(true);
    for (const eventName of ["workflow_dispatch", "schedule"])
      expect(required(eventName, ["docs/x.md"])).toBe(true);
  });
  it("fails a run of the definition before ADR-0800 whose change reaches the ADE", () => {
    const verdict = (outputs, jobs = {}) => {
      const { legacy, ...inputs } = adeVerdictInputs({ plan: { outputs }, ...jobs });
      return {
        legacy: legacy === true,
        status: aggregateCiVerification({ ...complete, ...inputs }),
      };
    };
    const affected = (units) => ({ testSelection: "affected", testUnits: JSON.stringify(units) });
    // A hold reruns a run with the workflow it started with: no ADE job and no `ade` output.
    for (const outputs of [
      { testSelection: "none", testUnits: "[]" },
      affected(["packages/core", "scripts/release"]),
    ])
      expect(verdict(outputs), JSON.stringify(outputs)).toEqual({
        legacy: false,
        status: "passed",
      });
    for (const outputs of [
      affected(["packages/core", "packages/ui"]),
      affected(["apps/ade"]),
      { testSelection: "full", testUnits: "[]" },
      { testSelection: "affected", testUnits: "not json" },
      { testSelection: "affected", testUnits: '{"apps/ade":1}' },
      {},
    ])
      expect(verdict(outputs), JSON.stringify(outputs)).toEqual({ legacy: true, status: "failed" });
    // The current definition is judged by its own output and jobs, never by the units.
    const docsOnly = { testSelection: "none", testUnits: "[]" };
    expect(verdict({ ...docsOnly, ade: "" }).status).toBe("failed");
    expect(verdict(docsOnly, { ade: { result: "skipped" } }).status).toBe("failed");
    expect(
      verdict(
        { ...docsOnly, ade: "true" },
        { ade: { result: "success" }, "ade-browser": { result: "success" } },
      ),
    ).toEqual({ legacy: false, status: "passed" });
  });
  it("explicitly distinguishes a documentation-only pass from full coverage", () => {
    expect(
      aggregateCiVerification({
        ...complete,
        coverage: "documentation_only",
        build: "skipped",
        tests: "skipped",
        distribution: "skipped",
        distributionRequired: false,
      }),
    ).toBe("passed");
    expect(aggregateCiVerification({ ...complete, coverage: "documentation_only" })).toBe("failed");
    // ADR-0690: no coverage lets release intent skip tests.
    expect(
      aggregateCiVerification({
        ...complete,
        coverage: "release_pending",
        build: "skipped",
        tests: "skipped",
        distribution: "skipped",
        distributionRequired: false,
      }),
    ).toBe("failed");
  });
});
