import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { removeAbandonedStagedFiles } from "../src/index.js";
import { stagedPath } from "../src/staged-file.js";

let directory = "";
beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-staged-file-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const leave = (name: string) => writeFileSync(resolve(directory, name), "half");

it("removes only the staged files whose process has ended", async () => {
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  const live = basename(stagedPath(resolve(directory, "agents.json")));
  const kept = [
    live,
    "agents.json",
    // Not names a replacement stages: another writer owns these.
    `agents.json.${ended}.${randomUUID()}.tmp`,
    `.agents.json.${ended}.tmp`,
    `.agents.json.${ended}.${randomUUID()}.tmp.keep`,
  ];
  for (const name of kept) leave(name);
  const abandoned = live.replace(`.${process.pid}.`, `.${ended}.`);
  leave(abandoned);

  expect(await removeAbandonedStagedFiles(directory)).toBe(1);
  expect(readdirSync(directory).sort()).toEqual(kept.sort());
});
