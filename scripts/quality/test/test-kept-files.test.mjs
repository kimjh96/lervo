import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { getCompileCacheDir } from "node:module";
import { homedir, tmpdir } from "node:os";
import { resolve, sep } from "node:path";

import { afterEach, beforeEach, expect, inject, it } from "vitest";

import { keptTestFiles } from "../lib/test-kept-files.mjs";
import { shareModuleFiles } from "../lib/test-module-files.mjs";

const DAY = 24 * 60 * 60 * 1000;
let place;
let kept;
let run;
beforeEach(async () => {
  place = await mkdtemp(resolve(tmpdir(), "kept-"));
  kept = resolve(place, "kept");
  run = resolve(place, "run");
});
afterEach(() => rm(place, { recursive: true, force: true }));

it("gives the runs of some days one folder, and drops all but the last one before it", async () => {
  const at = (day) => keptTestFiles(run, { kept, now: day * DAY, env: {} });
  const first = await at(300);
  expect(await at(302)).toBe(first);
  const second = await at(303);
  expect(second).not.toBe(first);
  expect(existsSync(first)).toBe(true);
  const third = await at(306);
  expect((await readdir(kept)).map((name) => resolve(kept, name)).sort()).toEqual([second, third]);
});

it("keeps a CI job's files in its run", async () => {
  expect(await keptTestFiles(run, { kept, env: { CI: "true" } })).toBe(resolve(run, "kept"));
  expect(existsSync(kept)).toBe(false);
});

// The superuser may write in a folder closed to everyone.
it.skipIf(process.platform === "win32" || process.getuid() === 0)(
  "keeps the files in the run where the checkout may not be written",
  async () => {
    await mkdir(kept);
    await chmod(kept, 0o500);
    try {
      expect(await keptTestFiles(run, { kept, env: {} })).toBe(resolve(run, "kept"));
    } finally {
      await chmod(kept, 0o700);
    }
  },
);

/** A Vitest project whose server transforms each module to the code `codes` holds. */
function projectOf(codes) {
  return {
    vitenode: {
      codes,
      async fetchResult(id, transformMode) {
        return { ...this.codes[id], transformMode };
      },
    },
  };
}

it("lets every test process use the kept compile cache", () => {
  const cache = inject("lervoTestCompileCache");
  expect(getCompileCacheDir().startsWith(`${cache}${sep}`)).toBe(true);
});

it("writes a module once for all runs, and anew only when its code changed", async () => {
  const codes = { a: { code: "one" }, again: { code: "one" }, b: { code: "two" } };
  const first = projectOf(codes);
  await shareModuleFiles(first, kept);
  const [a, again, b] = await Promise.all(
    Object.keys(codes).map((id) => first.vitenode.fetchResult(id, "ssr")),
  );
  expect(await Promise.all([a, b].map(({ id }) => readFile(id, "utf8")))).toEqual(["one", "two"]);
  expect(again.id).toBe(a.id);
  expect(a).toMatchObject({ code: "one", transformMode: "ssr" });
  const written = await stat(a.id);

  const later = projectOf({ ...codes, b: { code: "changed" } });
  await shareModuleFiles(later, kept);
  expect((await later.vitenode.fetchResult("a", "ssr")).id).toBe(a.id);
  expect((await stat(a.id)).ino).toBe(written.ino);
  expect(await readFile((await later.vitenode.fetchResult("b", "ssr")).id, "utf8")).toBe("changed");
  expect(await readdir(kept)).toHaveLength(3);
});

it("leaves a module Node loads itself, and one without code, as they are", async () => {
  const codes = { external: { externalize: "/x.js", code: "x" }, none: {} };
  const project = projectOf(codes);
  await shareModuleFiles(project, kept);
  expect(await project.vitenode.fetchResult("external", "ssr")).toEqual({
    ...codes.external,
    transformMode: "ssr",
  });
  expect(await project.vitenode.fetchResult("none", "ssr")).toEqual({ transformMode: "ssr" });
  expect(await readdir(kept)).toEqual([]);
});

it.skipIf(process.platform === "win32")(
  "gives a test's new repository Git's folders without its sample hooks",
  async () => {
    const repository = resolve(place, "repository");
    execFileSync("git", ["init", "-q", repository]);
    expect(await readdir(resolve(repository, ".git/hooks"))).toEqual([]);
    expect(await readFile(resolve(repository, ".git/info/exclude"), "utf8")).toBe("");
    expect(existsSync(resolve(homedir(), "git-template"))).toBe(true);
  },
);
