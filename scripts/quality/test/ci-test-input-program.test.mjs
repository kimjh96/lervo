import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import program from "../lib/ci-test-input-program.cjs";

const { runsNoProgram, startsNode } = program;
const node = process.execPath;
let directory;

beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-ci-program-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function script(name, firstLine, mode = 0o700) {
  const file = resolve(directory, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${firstLine}\n`);
  await chmod(file, mode);
  return file;
}

const starts = (command, path = dirname(node)) => startsNode(command, { directory, path, node });

it("finds Node by its path, by a link, and on the PATH of the child", async () => {
  await symlink(node, resolve(directory, "linked"));
  expect(starts(node)).toBe(true);
  expect(starts("./linked")).toBe(true);
  expect(starts("node")).toBe(true);
  // A folder of the PATH can be named from the child's directory.
  expect(starts("linked", "missing:.")).toBe(true);
  expect(starts("linked")).toBe(false);
  expect(starts("node", null)).toBe(false);
  expect(starts("missing")).toBe(false);
});

it("takes the first program of the PATH that can run", async () => {
  await script("first/node", "#!/bin/sh");
  await script("second/node", "#!/bin/sh", 0o600);
  const path = (folder) => `${resolve(directory, folder)}:${dirname(node)}`;
  expect(starts("node", path("first"))).toBe(false);
  expect(starts("node", path("second"))).toBe(true);
});

it.each([
  ["#!/usr/bin/env node", true],
  ["#!/usr/bin/env -S node --no-warnings", true],
  [`#! ${node} --no-warnings`, true],
  ["#!/bin/sh", false],
  ["#!/usr/bin/env -i node", false],
  ["#!/usr/bin/env", false],
  ["node", false],
])("reads the first line of a script: %s", async (line, answer) => {
  await script("tool", line);
  expect(starts("./tool")).toBe(answer);
});

it("knows when Node only answers a question about itself", () => {
  expect(runsNoProgram(["--version"])).toBe(true);
  expect(runsNoProgram(["tool.mjs", "--version"])).toBe(false);
  expect(runsNoProgram([])).toBe(false);
});
