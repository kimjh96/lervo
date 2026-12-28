import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it } from "vitest";

import { applyLifecycleEffect } from "../src/lifecycle-effect-hold.js";

const PAGE = "NOTE.md";
const [BEFORE, AFTER] = ["# Note\n", "# Note\n\nPlanned.\n"];
const OWNER = ["-c", "user.name=Owner", "-c", "user.email=owner@example.invalid"];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-effect-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...OWNER, ...args]);
  git("init", "-q", "-b", "main");
  await writeFile(resolve(root, PAGE), BEFORE);
  git("add", "-A");
  git("commit", "-q", "-m", "start");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const at = () => readFile(resolve(root, PAGE), "utf8");
const write = () => writeFile(resolve(root, PAGE), AFTER);

function effect(input: { apply: () => Promise<void>; assertCurrent: () => Promise<void> }) {
  return applyLifecycleEffect({
    repositoryRoot: root,
    writes: new Map([[PAGE, sha256(AFTER)]]),
    notice: {
      effect: "knowledge_migration",
      planId: "kplan_fixture",
      reason: "fixture",
      crossCheck: "fixture reviewer agreed",
    },
    generated: false,
    ...input,
  });
}

it("puts the writes back when the lease is lost after a plan applied", async () => {
  await expect(
    effect({ apply: write, assertCurrent: () => Promise.reject(new Error("the lease is lost")) }),
  ).rejects.toMatchObject({
    code: "knowledge_apply_failed",
    cause: { message: "the lease is lost" },
  });
  expect(await at()).toBe(BEFORE);
});

it("leaves the planned bytes another process landed when the plan is refused", async () => {
  const apply = async () => {
    await write();
    throw new Error("the plan is stale");
  };
  await expect(effect({ apply, assertCurrent: () => Promise.resolve() })).rejects.toMatchObject({
    code: "knowledge_apply_failed",
    cause: { message: "the plan is stale" },
  });
  expect(await at()).toBe(AFTER);
});
