import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { knowledgeGlobMatch } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lessonPathForm } from "../src/lesson-path-form.js";
import { trigger } from "../src/terminal-knowledge-trigger.js";
import { commitFiles, learnedPaths } from "../src/work-learned-paths.js";

const FILE = "apps/cli/src/x.ts";
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-lesson-path-"));
  await mkdir(join(root, "apps/cli/src"), { recursive: true });
  await writeFile(join(root, FILE), "x");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync(
    "git",
    [
      "user.name=t",
      "user.email=t@example.invalid",
      "commit.gpgsign=false",
      "core.hooksPath=/dev/null",
    ]
      .flatMap((setting) => ["-c", setting])
      .concat(args),
    { cwd: root, encoding: "utf8" },
  ).trim();

const given = (path: string) => learnedPaths({ repositoryRoot: root, paths: [path], commit: null });

/** Whether a read of the file brings a lesson kept at the path. */
async function delivered(path: string): Promise<boolean> {
  const kept = await given(path);
  if ("refusal" in kept) return false;
  const read = await trigger(root, { kind: "read", paths: [join(root, FILE)] });
  if (read.kind !== "read") throw new Error("A read stays a read.");
  return kept.paths.some((glob) => read.paths.some((at) => knowledgeGlobMatch(glob, at) !== null));
}

describe("the form a lesson's path is kept in (pli_027a1516)", () => {
  it("is the one a read of the file is matched in, however the path was written", async () => {
    for (const path of [
      FILE,
      `./${FILE}`,
      "apps//cli/src/x.ts",
      "apps/cli/../cli/src/x.ts",
      `${FILE}/`,
      "apps/cli",
      "./apps/cli/",
      "./apps/**",
      "apps//cli/src/*.ts",
      "apps/*/",
    ])
      expect(await delivered(path), path).toBe(true);
    expect(await delivered(join(root, FILE)), "absolute").toBe(true);
    expect(await given(`./${FILE}`)).toEqual({ paths: [FILE] });
    expect(await given("./apps//cli")).toEqual({ paths: ["apps/cli/"] });
    expect(await given("apps/*/")).toEqual({ paths: ["apps/*/"] });
  });

  it("takes the letters the disk lists, where it finds a path written with others", async () => {
    const other = "Apps/CLI/src/X.ts";
    const ignoresCase = await stat(join(root, other)).then(
      () => true,
      () => false,
    );
    expect(await given(other)).toMatchObject(
      ignoresCase ? { paths: [FILE] } : { code: "work_learned_path_missing" },
    );
  });

  it("keeps a folder still to come a folder, and a commit's file a file", async () => {
    expect(await lessonPathForm(root, "./packages/new/")).toEqual({ path: "packages/new/" });
    expect(await lessonPathForm(root, "packages//new")).toEqual({ path: "packages/new" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "one");
    await rm(join(root, "apps"), { recursive: true });
    const commit = git("rev-parse", "HEAD");
    const from = (path: string) => learnedPaths({ repositoryRoot: root, paths: [path], commit });
    expect(await from(`./${FILE}/`)).toEqual({ paths: [FILE] });
    expect(await from("apps//cli")).toEqual({ paths: ["apps/cli/"] });
  });

  it("keeps a link's own name, as a read through it does", async () => {
    await symlink("apps/cli", join(root, "link"));
    expect(await given("./link/src/x.ts")).toEqual({ paths: ["link/src/x.ts"] });
  });

  it("refuses the whole repository and a place outside it", async () => {
    for (const path of [".", "./", "apps/..", root])
      expect(await given(path), path).toMatchObject({ code: "work_learned_path_whole_repository" });
    for (const path of ["..", "../", "../apps/x.ts", tmpdir()])
      expect(await given(path), path).toMatchObject({ code: "work_learned_path_outside" });
  });

  it("names a commit's file as it is, whatever letters its name has", async () => {
    await writeFile(join(root, "apps/한 글.md"), "x");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "one");
    const files = await commitFiles(root, git("rev-parse", "HEAD"));
    expect(files.map((path) => path.normalize("NFC")).sort()).toEqual([FILE, "apps/한 글.md"]);
  });
});
