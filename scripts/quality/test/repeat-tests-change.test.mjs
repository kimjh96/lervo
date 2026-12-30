import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, it } from "vitest";

import { packPatch, readChange, unpackPatch } from "../lib/repeat-tests-change.mjs";

describe("the checkout a request to repeat tests is about (ADR-1142)", () => {
  let directory;
  let checkout;
  const gitIn =
    (cwd) =>
    (args, { env = {}, ...options } = {}) =>
      execFileSync("git", args, { cwd, env: { ...process.env, ...env }, ...options });
  const write = (name, text) => writeFileSync(join(checkout, name), text);
  let git;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "repeat-change-"));
    execFileSync("git", ["init", "--quiet", "--bare", join(directory, "origin")]);
    checkout = join(directory, "checkout");
    execFileSync("git", ["clone", "--quiet", join(directory, "origin"), checkout]);
    git = gitIn(checkout);
    write("source.ts", "one\n");
    write("a.test.ts", "test one\n");
    git(["add", "."]);
    git(["commit", "--quiet", "-m", "pushed"]);
    git(["push", "--quiet", "origin", "HEAD"]);
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const head = () => git(["rev-parse", "HEAD"]).toString().trim();

  it("sends commits not pushed, a planted fault, and a new test file against the pushed commit", () => {
    const pushed = head();
    write("source.ts", "two\n");
    git(["commit", "--quiet", "-am", "not pushed"]);
    write("source.ts", "planted\n");
    write("new.test.ts", "new test\n");
    write("note.txt", "a private note\n");
    write("staged.ts", "staged\n");
    write("gone.ts", "staged and removed\n");
    git(["add", "staged.ts", "gone.ts"]);
    rmSync(join(checkout, "gone.ts"));
    // Settings a person may have, which change what `git diff` prints.
    git(["config", "diff.noprefix", "true"]);
    git(["config", "color.ui", "always"]);
    const before = git(["status", "--porcelain"]).toString();
    const { base, patch, left } = readChange({ git, files: ["a.test.ts", "new.test.ts"] });
    assert.equal(base, pushed);
    assert.deepEqual(left, ["note.txt"]);
    assert.equal(git(["status", "--porcelain"]).toString(), before);

    const other = join(directory, "job");
    execFileSync("git", ["clone", "--quiet", join(directory, "origin"), other]);
    execFileSync("git", ["apply", "--binary", "-"], {
      cwd: other,
      input: unpackPatch(packPatch(patch)),
    });
    assert.equal(readFileSync(join(other, "source.ts"), "utf8"), "planted\n");
    assert.equal(readFileSync(join(other, "new.test.ts"), "utf8"), "new test\n");
    assert.equal(readFileSync(join(other, "staged.ts"), "utf8"), "staged\n");
    assert.throws(() => readFileSync(join(other, "note.txt")));
    assert.throws(() => readFileSync(join(other, "gone.ts")));
  });

  it("sends no difference for a checkout that is what was pushed", () => {
    const { base, patch, left } = readChange({ git, files: ["a.test.ts"] });
    assert.deepEqual(
      { base, packed: packPatch(patch), left },
      { base: head(), packed: "", left: [] },
    );
    assert.equal(unpackPatch("").length, 0);
  });

  it("names no base when no commit was pushed", () => {
    git([
      "update-ref",
      "-d",
      `refs/remotes/origin/${git(["branch", "--show-current"]).toString().trim()}`,
    ]);
    assert.equal(readChange({ git, files: ["a.test.ts"] }), null);
  });
});
