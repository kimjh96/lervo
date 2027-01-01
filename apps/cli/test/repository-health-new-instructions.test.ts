// ADR-1219: the resident's health pass brings the record of new instructions up to date, and a record
// it cannot write is its failure, never silence.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { readNewInstructions } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";

const execute = promisify(execFile);

let root: string;
const git = (...args: string[]) =>
  execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
const say = async (text: string) => {
  await writeFile(resolve(root, "AGENTS.md"), text);
  await git("add", "AGENTS.md");
  await git("commit", "-qm", "x");
};

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-health-instructions-"));
  await git("init", "-q", "-b", "main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_healthinstructi" }));
  await (await openProjectStorage(root)).close();
  await say("Push.\n");
  await say("Push. Ask first.\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("brings the record up to date", async () => {
  expect((await prefetchRepositoryHealth(root)).failure).toBeNull();
  expect((await readNewInstructions(root))!.texts).toMatchObject([
    { statements: [{ text: "Ask first." }] },
  ]);
});

it("gives back the failure of a record it cannot write, after health was published", async () => {
  // A folder where the record belongs takes no file in its place.
  await mkdir(resolve(root, ".lervo/state/new-instructions.json/held"), { recursive: true });
  const { repository, failure } = await prefetchRepositoryHealth(root);
  expect(repository.revision).not.toBeNull();
  expect(failure).toMatchObject({ syscall: "rename" });
});
