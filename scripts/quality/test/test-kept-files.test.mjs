import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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
    const choose = () => keptTestFiles(run, { kept, now: 0, env: {} });
    await mkdir(kept);
    // First no folder can be made there; then there is one, and it may only be read.
    for (const closed of [kept, resolve(kept, "0")]) {
      await chmod(closed, 0o500);
      try {
        expect(await choose()).toBe(resolve(run, "kept"));
      } finally {
        await chmod(closed, 0o700);
      }
      expect(await choose()).toBe(resolve(kept, "0"));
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

it("writes a kept module again when its file no longer holds the code", async () => {
  const project = () => projectOf({ a: { code: "one" } });
  const read = async (vitest) => {
    await shareModuleFiles(vitest, kept);
    const { id } = await vitest.vitenode.fetchResult("a", "ssr");
    return { id, code: await readFile(id, "utf8") };
  };
  const { id } = await read(project());
  for (const damaged of ["", "onE"]) {
    await writeFile(id, damaged);
    expect(await read(project())).toEqual({ id, code: "one" });
  }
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
