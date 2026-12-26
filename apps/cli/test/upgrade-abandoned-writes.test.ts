import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it } from "vitest";

import { applyWorkforceUpkeep } from "../src/upgrade-workforce-upkeep.js";

const STAGE = "abandoned_workforce_writes";
let root = "";
let workforce = "";

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-abandoned-writes-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_0123456789abcdef" }));
  workforce = (await resolveRepositoryCoordinationHome(root)).workforce;
});
afterEach(() => rm(root, { recursive: true, force: true }));

const upkeep = async () => {
  const receipt = {
    appliedStages: [] as string[],
    skippedStages: [] as { stage: string; reason: string }[],
  };
  await applyWorkforceUpkeep(root, receipt);
  return receipt;
};

it("removes what a crash left staged in the workforce home and each of its folders", async () => {
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  const folders = ["", "assignments", "conversation-changes"];
  for (const folder of folders) {
    mkdirSync(resolve(workforce, folder), { recursive: true, mode: 0o700 });
    for (const pid of [ended, process.pid])
      writeFileSync(resolve(workforce, folder, `.a.json.${pid}.${randomUUID()}.tmp`), "half", {
        mode: 0o600,
      });
  }

  expect((await upkeep()).appliedStages).toEqual([STAGE]);
  for (const folder of folders) {
    const staged = readdirSync(resolve(workforce, folder)).filter((name) => name.endsWith(".tmp"));
    expect(staged).toEqual([expect.stringContaining(`.${process.pid}.`)]);
  }
  expect(await upkeep()).toEqual({ appliedStages: [], skippedStages: [] });
});

it("creates no coordination home where there is none", async () => {
  const home = dirname(workforce);
  rmSync(home, { recursive: true });
  expect(await upkeep()).toEqual({ appliedStages: [], skippedStages: [] });
  expect(existsSync(home)).toBe(false);
});

it.skipIf(process.platform === "win32")("says so when it could not finish", async () => {
  const closed = resolve(workforce, "closed");
  mkdirSync(closed, { mode: 0o000 });
  expect(await upkeep()).toEqual({
    appliedStages: [],
    skippedStages: [{ stage: STAGE, reason: `${STAGE}_failed` }],
  });
  chmodSync(closed, 0o700);
});
