import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  applyRepositoryLayoutMigrationPlan,
  createRepositoryLayoutMigrationPlan,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { prepareConvergenceLifecycle } from "../src/lifecycle-prefix.js";
import { fixture } from "./fixture.js";
import { obligationInput, seamContext, workforceSeam } from "./stage-seam-fixture.js";

vi.mock(
  "../src/workforce.js",
  async () => (await import("./stage-seam-fixture.js")).workforceSeam.module,
);

const execute = promisify(execFile);
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  workforceSeam.reset();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function git(root: string, ...args: string[]): Promise<string> {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
  return (await execute("git", ["-C", root, ...identity, ...args])).stdout;
}

// ADR-0927: the owner's .gitignore says nothing about the generated pages.
it("commits its own ignore file instead of parking a change to the owner's", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  // Settle the routes first, so that the ignore rule is all that is left to plan.
  const routes = await createRepositoryLayoutMigrationPlan({ repositoryRoot: f.root });
  await applyRepositoryLayoutMigrationPlan({
    plan: routes,
    itemBindings: routes.userUpdates.map(({ operationId, approvalHash }) => ({
      operationId,
      approvalHash,
    })),
    now: new Date(),
    recordApplied: () => undefined,
  });
  const ownRules = "node_modules/\n";
  await writeFile(resolve(f.root, ".gitignore"), ownRules);
  await git(f.root, "add", "-A");
  await git(f.root, "commit", "-m", "keep the owner's own rules only");

  const state = obligationInput(
    "kconv_publication_ignore",
    await discoverConvergenceBaseline(f.root, f.events, f.artifacts),
  );
  expect(
    await prepareConvergenceLifecycle(seamContext(f.storage), state, () => undefined),
  ).toMatchObject({ failureCode: null });

  expect(await readFile(resolve(f.root, ".gitignore"), "utf8")).toBe(ownRules);
  expect(
    (await git(f.root, "log", "--format=%s", "--", "docs/knowledge/.gitignore")).trim(),
  ).not.toBe("");
  expect(
    (await git(f.root, "log", "--format=%H", "--", ".gitignore")).trim().split("\n"),
  ).toHaveLength(2);
  expect(await git(f.root, "log", "--format=%B")).toContain(
    "refreshed the files of the document layout that Lervo owns",
  );
});
