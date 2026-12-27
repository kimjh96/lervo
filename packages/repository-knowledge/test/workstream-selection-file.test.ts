import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { writeWorkstreamSelectionFile } from "../src/workstream-selection-file.js";

const PATH = ".lervo/state/workstreams/current.json";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-selection-file-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const folder = () => dirname(resolve(root, PATH));

it("completes every one of many writes at once and leaves only the file, for its owner", async () => {
  const contents = Array.from({ length: 20 }, (_, index) => `content ${index}\n`);

  await Promise.all(contents.map((content) => writeWorkstreamSelectionFile(root, PATH, content)));

  expect(contents).toContain(await readFile(resolve(root, PATH), "utf8"));
  expect(await readdir(folder())).toEqual(["current.json"]);
  expect((await stat(resolve(root, PATH))).mode & 0o777).toBe(0o600);
});

it("removes what a killed write left and keeps what a running one is writing", async () => {
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  const abandoned = `.current.json.${ended}.${randomUUID()}.tmp`;
  const running = `.current.json.${process.ppid}.${randomUUID()}.tmp`;
  await mkdir(folder(), { recursive: true });
  for (const name of [abandoned, running]) await writeFile(resolve(folder(), name), "half");

  await writeWorkstreamSelectionFile(root, PATH, "whole\n");

  expect((await readdir(folder())).sort()).toEqual([running, "current.json"].sort());
});
