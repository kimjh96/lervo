import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, it } from "vitest";

import { landingBranches } from "../lib/landing-branches.mjs";
import { gitPort } from "../lib/main-red-marker.mjs";
import { gitDataApi, gitIn } from "./fixtures/git-data-api.mjs";

const repository = "kimjh96/lervo";
const LANDING = "landing/1-a";
const lines = (...changed) =>
  Array.from({ length: 9 }, (_, index) => changed[index] ?? `line ${index}`).join("\n") + "\n";

describe("a head GitHub calls a conflict (ADR-1083)", () => {
  let root;
  let work;
  let hosted;
  const git = (...args) => gitIn(work, args);

  /** Commits `files` on the current branch; a null content deletes the file. */
  function commit(files) {
    for (const [path, content] of Object.entries(files))
      if (content === null) git("rm", "-q", path);
      else writeFileSync(join(work, path), content);
    git("add", "-A");
    git("commit", "-q", "-m", "change");
    return git("rev-parse", "HEAD");
  }

  /** Opens the landing at `tip`, and joins `head` from a checkout that has neither of them. */
  async function joinHead(tip, head) {
    git("push", "-q", hosted, `${tip}:refs/heads/${LANDING}`, `${head}:refs/heads/topic`);
    const checkout = join(root, "checkout");
    gitIn(root, ["init", "-q", checkout]);
    gitIn(checkout, ["remote", "add", "origin", hosted]);
    const { api, calls } = gitDataApi({ directory: hosted, repository });
    const branches = landingBranches({ api, repository, git: gitPort(checkout) });
    const answer = await branches.join(LANDING, head, "Merge pull request #1");
    return {
      ...{ answer, checkout, calls: calls.map(({ call }) => call) },
      landing: gitIn(hosted, ["rev-parse", `refs/heads/${LANDING}`]),
    };
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "landing-git-merge-"));
    work = join(root, "work");
    hosted = join(root, "hosted.git");
    gitIn(root, ["init", "-q", "-b", "main", work]);
    gitIn(root, ["init", "-q", "--bare", hosted]);
    gitIn(hosted, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    commit({ "shared.txt": lines(), "gone.txt": "old\n", "own.txt": "own\n" });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /**
   * As #2858 on 2026-12-28: a branch merged an approved head before that head landed, then merged
   * `main` too. Both the head and that `main` are now merge bases of the branch and `main`.
   */
  function crissCross() {
    const base = git("rev-parse", "HEAD");
    git("switch", "-q", "-c", "approved");
    const approved = commit({ "shared.txt": lines("approved") });
    git("switch", "-q", "main");
    const olderMain = commit({ "main.txt": "main\n" });
    git("switch", "-q", "-c", "branch", base);
    git("merge", "-q", "--no-edit", approved);
    git("merge", "-q", "--no-edit", olderMain);
    const head = commit({
      "shared.txt": lines("approved, then changed"),
      "gone.txt": null,
      "new.txt": "새 파일\n",
    });
    git("switch", "-q", "main");
    git("merge", "-q", "--no-edit", approved);
    const tip = commit({ "shared.txt": lines("approved", ...Array(7), "main's own end") });
    assert.equal(git("merge-base", "--all", tip, head).split("\n").length, 2);
    return { olderMain, tip, head };
  }

  it("is joined when Git merges it with every merge base", async () => {
    const { olderMain, tip, head } = crissCross();
    // One base alone gives the conflict GitHub reports.
    const { status } = gitPort(work)([
      ...["merge-tree", "--write-tree", `--merge-base=${olderMain}`, tip, head],
    ]);
    assert.equal(status, 1);

    const { answer, landing, checkout } = await joinHead(tip, head);
    assert.deepEqual(answer, { outcome: "joined" });
    const read = (...args) => gitIn(hosted, args);
    assert.equal(read("log", "-1", "--format=%P", landing), `${tip} ${head}`);
    git("merge", "-q", "--no-edit", head);
    assert.equal(read("rev-parse", `${landing}^{tree}`), git("rev-parse", "HEAD^{tree}"));
    assert.equal(
      read("show", `${landing}:shared.txt`),
      lines("approved, then changed", ...Array(7), "main's own end").trimEnd(),
    );
    assert.match(
      read("log", "-1", "--format=%B", landing),
      /^Merge pull request #1\n\nGitHub reported a conflict here\./u,
    );
    // The checkout keeps no ref and no file of it.
    assert.equal(gitIn(checkout, ["for-each-ref"]), "");
    assert.equal(gitIn(checkout, ["status", "--porcelain"]), "");
  });

  it("stays a conflict when Git finds one too, and nothing is written", async () => {
    git("switch", "-q", "-c", "branch");
    const head = commit({ "shared.txt": lines("one") });
    git("switch", "-q", "main");
    const tip = commit({ "shared.txt": lines("other") });
    const { answer, landing, calls } = await joinHead(tip, head);
    assert.deepEqual(answer, { outcome: "conflicts" });
    assert.equal(landing, tip);
    assert.deepEqual(calls, ["POST merges", `GET git/ref/heads/${LANDING}`]);
  });

  it("is told the first commit it conflicts with, which a checkout without them fetches", async () => {
    git("switch", "-q", "-c", "branch");
    const head = commit({ "shared.txt": lines("one") });
    git("switch", "-q", "main");
    const tip = commit({ "main.txt": "main\n" });
    git("switch", "-q", "-c", "other");
    const other = commit({ "shared.txt": lines("other") });
    await joinHead(tip, head);
    git("push", "-q", hosted, `${other}:refs/heads/other`);
    const branches = landingBranches({ git: gitPort(join(root, "checkout")) });
    assert.equal(await branches.firstConflict({ head, commits: [tip, other] }), other);
    assert.equal(await branches.firstConflict({ head, commits: [tip] }), null);
    gitIn(join(root, "checkout"), ["remote", "set-url", "origin", join(root, "gone")]);
    const unknown = "f".repeat(40);
    await assert.rejects(
      branches.firstConflict({ head, commits: [unknown] }),
      /^Error: git fetch/u,
    );
  });

  it("joins a head that changes nothing any more", async () => {
    git("switch", "-q", "-c", "branch");
    const head = commit({ "shared.txt": lines("same") });
    git("switch", "-q", "main");
    commit({ "shared.txt": lines("other") });
    const tip = commit({ "shared.txt": lines("same") });
    const { answer, landing } = await joinHead(tip, head);
    assert.deepEqual(answer, { outcome: "joined" });
    assert.equal(gitIn(hosted, ["log", "-1", "--format=%P", landing]), `${tip} ${head}`);
  });

  it("fails the step, and blames no head, when Git cannot answer", async () => {
    const { tip, head } = crissCross();
    git("push", "-q", hosted, `${tip}:refs/heads/${LANDING}`);
    const { api } = gitDataApi({ directory: hosted, repository });
    const failing = (stderr) => (args) =>
      args[0] === "merge-tree" ? { status: 129, stdout: "", stderr } : gitPort(work)(args);
    const branches = landingBranches({ api, repository, git: failing("unknown option") });
    await assert.rejects(branches.join(LANDING, head, "Merge"), /git merge-tree: unknown option/u);
  });

  it("says so, and leaves the branch, when GitHub made another tree of the merge", async () => {
    const { tip, head } = crissCross();
    git("push", "-q", hosted, `${tip}:refs/heads/${LANDING}`);
    const { api } = gitDataApi({ directory: hosted, repository });
    const changed = async (path, options) =>
      path.endsWith("git/trees") ? { sha: "0".repeat(40) } : api(path, options);
    const branches = landingBranches({ api: changed, repository, git: gitPort(work) });
    assert.deepEqual(await branches.join(LANDING, head, "Merge"), { outcome: "changed" });
    assert.equal(gitIn(hosted, ["rev-parse", `refs/heads/${LANDING}`]), tip);
  });
});
