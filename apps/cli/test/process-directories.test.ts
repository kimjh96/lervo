import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { processDirectories, worksIn } from "../src/process-directories.js";

let base = "";
const working: ChildProcess[] = [];

beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-directories-")));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const child of working.splice(0)) {
    child.kill();
    await once(child, "exit");
  }
  await rm(base, { recursive: true, force: true });
});

const NAMES = [
  "plain",
  "한글 폴더",
  "tab\there",
  "back\\slash",
  "\\x41",
  "caret^A",
  "bell\u0007",
  "é",
];

// The resident core has no locale at all, a terminal has a UTF-8 one.
it.each([undefined, "C", "en_US.UTF-8"])(
  "sees a process at work in a directory of any name, with the locale %s",
  async (locale) => {
    for (const name of ["LANG", "LC_ALL", "LC_CTYPE"]) vi.stubEnv(name, locale);
    for (const name of NAMES) {
      const cwd = resolve(base, name);
      await mkdir(cwd);
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        cwd,
        stdio: "ignore",
      });
      await once(child, "spawn");
      working.push(child);
    }
    const directories = await processDirectories();
    const missed = NAMES.filter((name) => !worksIn(directories, resolve(base, name)));
    expect(missed).toEqual([]);
    expect(worksIn(directories, resolve(base, "한글"))).toBe(false);
  },
  60_000,
);

it("takes a composed and a decomposed spelling of one name as one directory", () => {
  const name = "/w/한글é";
  expect(worksIn([`${name.normalize("NFD")}/src`], name.normalize("NFC"))).toBe(true);
  expect(worksIn([name.normalize("NFC")], name.normalize("NFD"))).toBe(true);
});
