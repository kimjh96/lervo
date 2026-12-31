import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { gitBlobName, type GitObjectFormat } from "../src/git-blob-name.js";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lervo-git-blob-name-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe("the name of a Git blob", () => {
  it.each<GitObjectFormat>(["sha1", "sha256"])(
    "is the one Git gives in a %s repository",
    (format) => {
      const root = join(folder, format);
      execFileSync("git", ["init", "--quiet", `--object-format=${format}`, root]);
      for (const bytes of [Buffer.alloc(0), Buffer.from("한 줄\n"), Buffer.from([0, 255, 10])])
        expect(gitBlobName(bytes, format)).toBe(
          execFileSync("git", ["-C", root, "hash-object", "--stdin"], { input: bytes })
            .toString("utf8")
            .trim(),
        );
    },
  );
});
