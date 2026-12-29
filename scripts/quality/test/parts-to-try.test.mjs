import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkoutState, gitIn } from "../lib/changed-lines.mjs";
import { partsToTry } from "../lib/parts-to-try.mjs";

const SOURCE = "packages/x/src/fold.ts";
const TEST = "packages/x/test/fold.test.ts";
const GONE = "packages/x/test/gone.test.ts";

describe("what is tried of a branch's change", () => {
  let root;
  let git;
  const write = (path, text) => writeFile(join(root, path), text);
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-to-try-"));
    git = gitIn(root);
    await git("init", "-q", "-b", "main");
    await mkdir(join(root, "packages/x/src"), { recursive: true });
    await mkdir(join(root, "packages/x/test"));
    await write(SOURCE, "export const fold = () => 1;\nfirst();\n");
    await write("packages/x/src/same.ts", "same();\n");
    for (const test of [TEST, GONE]) await write(test, 'from "../src/fold.js"');
    await git("add", ".");
    await commit();
  });
  const commit = () => {
    const author = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    return git(...author, "-c", "commit.gpgsign=false", "commit", "-qm", "a", "--no-verify");
  };
  afterEach(() => rm(root, { recursive: true, force: true }));
  const toTry = (...paths) => partsToTry({ git, root, base: "main", paths });

  it("gives each changed source file its new parts and the tests that still stand", async () => {
    await write(SOURCE, "export const fold = () => 1;\nfirst();\nsecond();\n");
    await rm(join(root, GONE));
    await write("packages/x/src/new.ts", "new();\n");
    const { files, notInGit } = await toTry("");
    const text = "export const fold = () => 1;\nfirst();\nsecond();\n";
    expect(files).toMatchObject([{ file: SOURCE, text, tests: [TEST], leftOut: 0 }]);
    expect(files[0].parts.map(({ was }) => was)).toEqual(["second();"]);
    expect(notInGit).toEqual(["packages/x/src/new.ts"]);
  });

  it("takes the changed tests of the package, and only what this branch changed", async () => {
    await git("switch", "-qc", "topic");
    await write("packages/x/src/view.tsx", "shown();\n");
    await write("packages/x/src/run.mjs", "started();\n");
    await write("packages/x/src/notes.md", "started();\n");
    await write("packages/x/test/beside.test.ts", "nothing");
    await git("add", ".");
    await commit();
    await git("switch", "-q", "main");
    await write("packages/x/src/same.ts", "same();\nmoved();\n");
    await git("add", ".");
    await commit();
    await git("switch", "-q", "topic");
    await write(".gitignore", "made.ts\n");
    await write("made.ts", "made();\n");
    // The owner's own way of showing a diff changes nothing here.
    await git("config", "diff.external", "false");
    await git("config", "diff.noprefix", "true");
    await git("config", "color.ui", "always");
    const { files, notInGit } = await toTry("");
    expect(files.map(({ file, tests }) => [file, tests])).toEqual([
      ["packages/x/src/run.mjs", ["packages/x/test/beside.test.ts"]],
      ["packages/x/src/view.tsx", ["packages/x/test/beside.test.ts"]],
    ]);
    expect(notInGit).toEqual([]);
  });

  it("takes every line of a file the branch moved, as a new file", async () => {
    await git("switch", "-qc", "topic");
    const lines = Array.from({ length: 20 }, (_, index) => `step${index}();\n`);
    await write("packages/x/src/same.ts", lines.join(""));
    await git("add", ".");
    await commit();
    await git("branch", "-f", "main");
    await git("mv", "packages/x/src/same.ts", "packages/x/src/moved.ts");
    await git("config", "diff.renames", "true");
    const { files } = await toTry("");
    expect(files.map(({ file, parts }) => [file, parts.length > 19])).toEqual([
      ["packages/x/src/moved.ts", true],
    ]);
  });

  it("sees that the checkout moved or a file changed", async () => {
    const states = [await checkoutState(git), await checkoutState(git)];
    expect(states[0]).toBe(states[1]);
    await write("packages/x/src/same.ts", "same();\nmore();\n");
    states.push(await checkoutState(git));
    await git("add", ".");
    await commit();
    states.push(await checkoutState(git));
    expect(new Set(states).size).toBe(3);
  });

  it("reads an answer of Git that is longer than a process gives by default", async () => {
    const long = "x".repeat(2 * 1024 * 1024);
    await write("long.txt", long);
    await git("add", ".");
    expect(await git("show", ":long.txt")).toBe(long);
  });

  it("leaves out a file with no removable part, and one outside the asked paths", async () => {
    await write(SOURCE, "export const fold = () => 1;\nfirst();\nsecond();\n");
    await write("packages/x/src/same.ts", "same();\n// a remark\n");
    expect((await toTry("")).files.map(({ file }) => file)).toEqual([SOURCE]);
    expect((await toTry("same")).files).toEqual([]);
    expect((await toTry("same", "fold")).files).toHaveLength(1);
  });

  it("does not take a test it cannot read for one that is gone", async () => {
    await rm(join(root, GONE));
    await mkdir(join(root, GONE));
    await expect(toTry("")).rejects.toMatchObject({ code: "EISDIR" });
  });
});
