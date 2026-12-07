import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decideSupersede } from "../lib/ci-supersede-gate.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

// ADR-0741, decision 1: a main push skips its checks only for a head whose own run checks as much.
describe("superseded main push gate", () => {
  let root;
  const commits = {};
  const local = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = async (name, files) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        await rm(resolve(root, path));
        continue;
      }
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(resolve(root, path), content);
    }
    local("add", "--all");
    local("commit", "--quiet", "-m", name);
    commits[name] = local("rev-parse", "HEAD");
  };

  beforeAll(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ci-supersede-"));
    local("init", "--quiet", "--initial-branch=main");
    local("config", "user.name", "CI Fixture");
    local("config", "user.email", "ci@lervo.invalid");
    await commit("base", { "src/a.js": "0\n", "docs/a.md": "0\n" });
    await commit("code", { "src/a.js": "1\n" });
    await commit("documentation", { "docs/a.md": "1\n" });
    await commit("later code", { "src/a.js": "2\n" });
    // A merge whose first-parent change is documentation, though its branch began at code.
    local("switch", "--quiet", "-c", "topic");
    await commit("topic documentation", { "docs/b.md": "1\n" });
    local("switch", "--quiet", "main");
    local("merge", "--quiet", "--no-ff", "-m", "merge documentation", "topic");
    commits["merge documentation"] = local("rev-parse", "HEAD");
    await commit("intent", { "src/a.js": "3\n", ".changes/cli.yaml": "bump: patch\n" });
    await commit("hidden intent", {
      "src/a.js": "4\n",
      ".changes/cli.yaml": null,
      ".changes/.draft.yaml": "x\n",
    });
  });
  afterAll(async () => rm(root, { recursive: true, force: true }));

  const decide = ({ head, push = "code", distributionRequired = true, listed, fail = {} }) => {
    const calls = [];
    const git = (args) => {
      calls.push(args.slice(0, 2).join(" "));
      if (fail[args[0]]) throw Object.assign(new Error(args[0]), { status: 128 });
      if (args[0] === "ls-remote") {
        expect(args.slice(2)).toEqual(["https://github.com/owner/lervo.git", "refs/heads/main"]);
        return `${head}\trefs/heads/main\n`;
      }
      if (args[0] === "fetch") return "";
      return execFileSync("git", args, { cwd: root, encoding: "utf8" });
    };
    const decision = decideSupersede({
      repository: "owner/lervo",
      revision: commits[push],
      commits: listed ?? [{ author: { name: "Author" }, message: "feat: x\n\nbody" }],
      distributionRequired,
      git,
    });
    return { ...decision, calls };
  };

  it("runs a code push's tests when the newer head changes only documentation", () => {
    // Bora's case (pli_8f0ea657): B runs no shards, so skipping A would leave its code untested.
    expect(decide({ head: commits.documentation })).toMatchObject({
      superseded: false,
      reason: "head_runs_no_tests",
    });
    expect(decide({ head: commits["merge documentation"] })).toMatchObject({
      superseded: false,
      reason: "head_runs_no_tests",
    });
    // The documentation push that follows is the head's predecessor in turn: it is skipped only
    // for a code head, whose full run tests the code before it.
    expect(decide({ head: commits["later code"], push: "documentation" })).toMatchObject({
      superseded: true,
      reason: "head_runs_the_checks",
    });
  });

  it("skips for a newer head whose own run tests the code, and reads it with Git only", () => {
    expect(decide({ head: commits["later code"] })).toEqual({
      superseded: true,
      reason: "head_runs_the_checks",
      head: commits["later code"],
      calls: ["ls-remote --exit-code", "fetch --quiet", "diff --no-renames", "ls-tree --name-only"],
    });
    expect(decide({ head: commits.code })).toMatchObject({ superseded: false, reason: "head" });
  });

  it("runs the distribution checks when the newer head's pending intent skips them", () => {
    expect(decide({ head: commits.intent })).toMatchObject({
      superseded: false,
      reason: "head_skips_distribution",
    });
    // A run that skips distribution itself loses nothing to that head.
    expect(decide({ head: commits.intent, distributionRequired: false })).toMatchObject({
      superseded: true,
    });
    // The plan's `.changes/*.yaml` glob does not match a hidden file.
    expect(decide({ head: commits["hidden intent"] })).toMatchObject({ superseded: true });
  });

  it("runs the tests whenever a read fails", () => {
    for (const fail of [
      { "ls-remote": true },
      { fetch: true },
      { diff: true },
      { "ls-tree": true },
    ])
      expect(decide({ head: commits["later code"], fail })).toMatchObject({ superseded: false });
    for (const head of ["", "main", "a".repeat(39)])
      expect(decide({ head })).toMatchObject({ superseded: false, reason: "head_unreadable" });
  });

  it("never skips a push that may bring a release preparation, and does not read the head", () => {
    const feature = { author: { name: "A" }, message: "feat: y" };
    for (const prepared of [
      { author: { name: "lervo-release[bot]" }, message: "chore(cli): prepare release" },
      { author: { name: "Someone" }, message: "chore(ade): prepare release\n\nbody" },
    ])
      expect(decide({ head: commits["later code"], listed: [feature, prepared] })).toEqual({
        superseded: false,
        reason: "release_preparation_possible",
        head: null,
        calls: [],
      });
    // Only the release bot prepares the CLI; GitHub lists at most 2,048 commits, so a list that
    // long may hide a preparation.
    expect(
      decide({
        head: commits["later code"],
        listed: [{ author: { name: "Someone" }, message: "chore(cli): prepare release" }],
      }),
    ).toMatchObject({ superseded: true });
    expect(
      decide({ head: commits["later code"], listed: Array.from({ length: 2048 }, () => feature) }),
    ).toMatchObject({ superseded: false, reason: "release_preparation_possible" });
  });

  it("succeeds without an output when the gate itself fails, so the tests run", async () => {
    const output = resolve(root, "gate-output");
    await writeFile(output, "");
    const result = spawnSync(
      "node",
      [resolve(repositoryRoot, "scripts/quality/ci-supersede-gate.mjs")],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_PATH: resolve(root, "missing-event.json"),
          GITHUB_OUTPUT: output,
          GITHUB_SHA: commits.code,
          REPOSITORY: "owner/lervo",
        },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::warning title=Superseded gate::gate_failed");
    expect(await readFile(output, "utf8")).toBe("");
  });
});
