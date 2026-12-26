// The decision-number commands as an agent and the pre-push check run them, in worktrees of one
// scratch clone.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, it } from "vitest";

const take = resolve(import.meta.dirname, "../take-decision-number.mjs");
const check = resolve(import.meta.dirname, "../check-decision-numbers.mjs");
const CLAIMS = "refs/lervo/decision-numbers/";
const roots = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true }))));

const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
const git = (cwd, ...args) =>
  execFileSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

async function commitRecord(cwd, name) {
  await mkdir(join(cwd, "docs/decisions/x"), { recursive: true });
  await writeFile(join(cwd, "docs/decisions/x", name), `# ${name}\n`);
  git(cwd, "add", "docs");
  git(cwd, "commit", "--quiet", "-m", `docs: add ${name}`);
}

/** Merges `branch`, and adds the record `name` in the merge commit itself. */
async function mergeAdding(cwd, branch, name) {
  git(cwd, "merge", "--quiet", "--no-ff", "--no-commit", branch);
  await commitRecord(cwd, name);
}

/** A clone whose `main` holds record 0001, and two worktrees of it on their own branches. */
async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "decision-number-"));
  roots.push(root);
  const [remote, clone, one, two] = ["remote.git", "clone", "one", "two"].map((name) =>
    join(root, name),
  );
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", clone);
  git(clone, "remote", "add", "origin", remote);
  await commitRecord(clone, "0001-first.md");
  git(clone, "push", "--quiet", "origin", "main");
  git(clone, "worktree", "add", "--quiet", "-b", "one", one);
  git(clone, "worktree", "add", "--quiet", "-b", "two", two);
  return { clone, one, two };
}

const takeIn = (cwd, title) =>
  promisify(execFile)(process.execPath, [take, title], { cwd }).then(({ stdout }) => stdout.trim());

function checkIn(cwd) {
  const base = git(cwd, "merge-base", "HEAD", "origin/main");
  const range = ["--base", base, "--head", "HEAD"];
  const against = ["--remote", "origin", "--default-branch", "refs/remotes/origin/main"];
  const ran = spawnSync(process.execPath, [check, ...range, ...against], { cwd, encoding: "utf8" });
  return { status: ran.status, stderr: ran.stderr };
}

describe("taking a decision number", () => {
  it("gives records that ask at once a number each, and one record the same one again", async () => {
    const { one, two } = await scratch();
    const names = await Promise.all([
      takeIn(one, "Alpha"),
      takeIn(two, "Beta"),
      takeIn(one, "Gamma"),
      takeIn(two, "Delta"),
    ]);
    assert.deepEqual(names.map((name) => name.slice(0, 4)).toSorted(), [
      "0002",
      "0003",
      "0004",
      "0005",
    ]);
    assert.equal(await takeIn(two, "Alpha"), names[0]);
  });

  it("passes over a number a branch committed without taking it", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-untaken.md");
    assert.equal(await takeIn(two, "Beta"), "0003-beta.md");
  });

  it("passes over the number a record was renamed to", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-untaken.md");
    git(one, "mv", "docs/decisions/x/0002-untaken.md", "docs/decisions/x/0003-untaken.md");
    git(one, "commit", "--quiet", "-m", "docs: renumber");
    assert.equal(await takeIn(two, "Beta"), "0004-beta.md");
  });

  it("passes over a number only a merge commit added", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-alpha.md");
    await commitRecord(two, "0003-beta.md");
    await mergeAdding(two, "one", "0004-gamma.md");
    assert.equal(await takeIn(one, "Delta"), "0005-delta.md");
  });

  it("gives no number when Git cannot write the claim", async () => {
    const { clone, one } = await scratch();
    const claims = join(clone, ".git", CLAIMS);
    await mkdir(claims, { recursive: true });
    await writeFile(join(claims, "0002.lock"), "");
    await assert.rejects(takeIn(one, "Alpha"), /0002\.lock/u);
  });

  it("reads the whole repository from a folder inside it", async () => {
    const { one } = await scratch();
    assert.equal(await takeIn(join(one, "docs"), "Alpha"), "0002-alpha.md");
  });

  it("drops the claim once the default branch holds the record", async () => {
    const { clone, one } = await scratch();
    await commitRecord(one, await takeIn(one, "Alpha"));
    git(one, "push", "--quiet", "origin", "one:main");
    assert.equal(await takeIn(one, "Beta"), "0003-beta.md");
    assert.equal(git(clone, "for-each-ref", "--format=%(refname)", CLAIMS), `${CLAIMS}0003`);
  });

  it("refuses to take one for no title", async () => {
    const { one } = await scratch();
    const ran = spawnSync(process.execPath, [take], { cwd: one, encoding: "utf8" });
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /^decision_title_missing: /u);
  });
});

describe("checking the decision numbers a push brings", () => {
  it("passes the first of two branches with one number and refuses the second", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-alpha.md");
    await commitRecord(two, "0002-beta.md");
    assert.deepEqual(checkIn(one), { status: 0, stderr: "" });
    const second = checkIn(two);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /^decision_number_taken: /u);
    assert.match(second.stderr, /0002-beta\.md: 0002 is "alpha" in this clone's claims/u);
    assert.deepEqual(checkIn(one), { status: 0, stderr: "" });
  });

  it("says what it needs when the range is missing", async () => {
    const { one } = await scratch();
    const ran = spawnSync(process.execPath, [check], { cwd: one, encoding: "utf8" });
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /^decision_check_range_missing: /u);
  });

  it("refuses a number a branch pushed before numbers were claimed", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-alpha.md");
    git(one, "push", "--quiet", "origin", "one");
    await commitRecord(two, "0002-beta.md");
    assert.match(checkIn(two).stderr, /0002 is "alpha" on a pushed branch/u);
  });

  it("refuses a number only a pushed merge commit added", async () => {
    const { clone, one, two } = await scratch();
    git(clone, "branch", "three");
    await commitRecord(one, "0002-alpha.md");
    await commitRecord(two, "0003-beta.md");
    await mergeAdding(two, "one", "0004-gamma.md");
    git(two, "push", "--quiet", "origin", "two");
    git(one, "switch", "--quiet", "three");
    await commitRecord(one, "0004-delta.md");
    assert.match(checkIn(one).stderr, /0004 is "gamma" on a pushed branch/u);
  });

  it("passes a merge that only brings another branch's record", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-alpha.md");
    git(one, "push", "--quiet", "origin", "one");
    await commitRecord(two, "0003-beta.md");
    git(two, "merge", "--quiet", "--no-ff", "--no-edit", "one");
    assert.deepEqual(checkIn(two), { status: 0, stderr: "" });
    assert.deepEqual(checkIn(one), { status: 0, stderr: "" });
  });

  it("refuses a number the default branch took after this branch started", async () => {
    const { one, two } = await scratch();
    await commitRecord(two, "0002-beta.md");
    await commitRecord(one, "0002-alpha.md");
    git(one, "push", "--quiet", "origin", "one:main");
    assert.match(checkIn(two).stderr, /0002 is "alpha" on the default branch/u);
  });

  it("passes a branch stacked on another, and a record that changed its title", async () => {
    const { one, two } = await scratch();
    await commitRecord(one, "0002-alpha.md");
    assert.equal(checkIn(one).status, 0);
    git(one, "push", "--quiet", "origin", "one");
    git(two, "merge", "--quiet", "--ff-only", "one");
    git(two, "mv", "docs/decisions/x/0002-alpha.md", "docs/decisions/x/0002-better-title.md");
    git(two, "commit", "--quiet", "-m", "docs: retitle");
    assert.deepEqual(checkIn(two), { status: 0, stderr: "" });
  });
});
