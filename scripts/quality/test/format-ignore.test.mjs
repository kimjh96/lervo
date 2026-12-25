import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as prettier from "prettier";
import { afterEach, describe, it } from "vitest";

import { readFormatIgnore } from "../lib/format-ignore.mjs";

const roots = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true }))));

async function repository(listed) {
  const root = await mkdtemp(join(tmpdir(), "format-ignore-"));
  roots.push(root);
  if (listed !== undefined) await writeFile(join(root, ".prettierignore"), listed);
  return root;
}

const LISTED = [
  "**/dist/",
  "coverage/",
  "generated/*",
  "!generated/kept.md",
  "# a comment",
  "/docs/frozen.md",
  "/docs/with space.md",
  "lock.yaml",
  "",
].join("\n");
const PATHS = [
  "a.md",
  "apps/cli/dist/a.md",
  "coverage/deep/a.md",
  "docs/frozen.md",
  "docs/frozen.md.md",
  "docs/with space.md",
  "generated/kept.md",
  "generated/other.md",
  "nested/docs/frozen.md",
  "nested/lock.yaml",
  "packages/a/node_modules/b/c.md",
];

describe("the paths Prettier leaves alone", () => {
  it("answers as Prettier does for each path", async () => {
    const root = await repository(LISTED);
    const ignored = await readFormatIgnore(root);
    for (const path of PATHS) {
      const expected = await prettier.getFileInfo(join(root, path), {
        ignorePath: join(root, ".prettierignore"),
        withNodeModules: false,
      });
      assert.equal(ignored(path), expected.ignored, path);
    }
    assert.deepEqual(
      PATHS.filter((path) => !ignored(path)),
      ["a.md", "docs/frozen.md.md", "generated/kept.md", "nested/docs/frozen.md"],
    );
  });

  it("reads the list once, not again for each path", async () => {
    const root = await repository("/listed.md\n");
    const ignored = await readFormatIgnore(root);
    await rm(join(root, ".prettierignore"));
    assert.equal(ignored("listed.md"), true);
    assert.equal(ignored("other.md"), false);
  });

  it("ignores only node_modules when the repository lists nothing", async () => {
    const ignored = await readFormatIgnore(await repository());
    assert.equal(ignored("a.md"), false);
    assert.equal(ignored("node_modules/a.md"), true);
  });

  it("fails when the list exists but cannot be read", async () => {
    await assert.rejects(readFormatIgnore(join(await repository(""), ".prettierignore")), {
      code: "ENOTDIR",
    });
  });
});
