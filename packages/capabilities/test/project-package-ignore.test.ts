import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { applyCapabilityMigration, createCapabilityMigrationPlan } from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (root: string, args: string[]) =>
  execFileSync("git", ["-c", "maintenance.auto=false", ...args], { cwd: root, encoding: "utf8" });

it("keeps every project package version it installs out of Git (ADR-0775)", async () => {
  const repositoryRoot = await mkdtemp(resolve(tmpdir(), "lervo-package-ignore-"));
  roots.push(repositoryRoot);
  git(repositoryRoot, ["init", "--quiet"]);
  const skillRoot = resolve(repositoryRoot, ".agents/skills/table-check");
  await mkdir(skillRoot, { recursive: true });
  const write = (body: string) =>
    writeFile(
      resolve(skillRoot, "SKILL.md"),
      `---\nname: table-check\ndescription: Check tables.\n---\n${body}`,
    );
  await write("| a | b |\n");
  git(repositoryRoot, ["add", ".agents"]);
  git(repositoryRoot, [
    "-c",
    "user.name=Lervo Test",
    "-c",
    "user.email=test@lervo.invalid",
    "commit",
    "--quiet",
    "-m",
    "skill",
  ]);
  await applyCapabilityMigration(await createCapabilityMigrationPlan(repositoryRoot));
  await write("| a  | b  |\n");
  await applyCapabilityMigration(await createCapabilityMigrationPlan(repositoryRoot));

  expect(git(repositoryRoot, ["status", "--porcelain", "--untracked-files=all"])).toBe(
    " M .agents/skills/table-check/SKILL.md\n",
  );
});

it("marks a checkout that installed packages before the rule, with no skill changed", async () => {
  const repositoryRoot = await mkdtemp(resolve(tmpdir(), "lervo-package-ignore-earlier-"));
  roots.push(repositoryRoot);
  git(repositoryRoot, ["init", "--quiet"]);
  const skillRoot = resolve(repositoryRoot, ".agents/skills/table-check");
  await mkdir(skillRoot, { recursive: true });
  await writeFile(
    resolve(skillRoot, "SKILL.md"),
    "---\nname: table-check\ndescription: Check tables.\n---\n| a | b |\n",
  );
  git(repositoryRoot, ["add", ".agents"]);
  git(repositoryRoot, [
    "-c",
    "user.name=Lervo Test",
    "-c",
    "user.email=test@lervo.invalid",
    "commit",
    "--quiet",
    "-m",
    "skill",
  ]);
  // A release before ADR-0775 left table-check@1.0.0 with no ignore file.
  await applyCapabilityMigration(await createCapabilityMigrationPlan(repositoryRoot));
  const ignore = resolve(repositoryRoot, ".lervo/capabilities/.gitignore");
  await rm(ignore);
  expect(await readdir(resolve(repositoryRoot, ".lervo/capabilities/packages"))).toEqual([
    "table-check@1.0.0",
  ]);

  const plan = await createCapabilityMigrationPlan(repositoryRoot);
  expect(plan).toMatchObject({ status: "ready", packageIgnore: "pending" });
  expect(plan.items.map((item) => item.action)).toEqual(["unchanged"]);
  expect(await applyCapabilityMigration(plan)).toMatchObject({
    status: "current",
    packageIgnore: "marked",
  });
  expect(git(repositoryRoot, ["status", "--porcelain", "--untracked-files=all"])).toBe("");

  const marked = await readFile(ignore, "utf8");
  const again = await createCapabilityMigrationPlan(repositoryRoot);
  expect(await applyCapabilityMigration(again)).toMatchObject({
    planId: again.planId,
    status: "current",
  });
  expect(await readFile(ignore, "utf8")).toBe(marked);
  expect(git(repositoryRoot, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
});

it("leaves an ignore file it finds in the capabilities folder as it is", async () => {
  const repositoryRoot = await mkdtemp(resolve(tmpdir(), "lervo-package-ignore-owned-"));
  roots.push(repositoryRoot);
  const owned = "# kept by the owner\n!packages/\n";
  await mkdir(resolve(repositoryRoot, ".lervo/capabilities"), { recursive: true });
  await writeFile(resolve(repositoryRoot, ".lervo/capabilities/.gitignore"), owned);
  const skillRoot = resolve(repositoryRoot, ".agents/skills/table-check");
  await mkdir(skillRoot, { recursive: true });
  await writeFile(
    resolve(skillRoot, "SKILL.md"),
    "---\nname: table-check\ndescription: Check tables.\n---\n| a | b |\n",
  );
  await applyCapabilityMigration(await createCapabilityMigrationPlan(repositoryRoot));

  expect(await readFile(resolve(repositoryRoot, ".lervo/capabilities/.gitignore"), "utf8")).toBe(
    owned,
  );
});
