import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitIn } from "../lib/changed-lines.mjs";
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
    const author = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    await git(...author, "-c", "commit.gpgsign=false", "commit", "-qm", "start", "--no-verify");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const toTry = (...paths) => partsToTry({ git, root, base: "main", paths });

  it("gives each changed source file its new parts and the tests that still stand", async () => {
    await write(SOURCE, "export const fold = () => 1;\nfirst();\nsecond();\n");
    await rm(join(root, GONE));
    await write("packages/x/src/new.ts", "new();\n");
    const { files, notInGit } = await toTry("");
    expect(files).toMatchObject([{ file: SOURCE, tests: [TEST], leftOut: 0 }]);
    expect(files[0].parts.map(({ was }) => was)).toEqual(["second();"]);
    expect(notInGit).toEqual(["packages/x/src/new.ts"]);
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
