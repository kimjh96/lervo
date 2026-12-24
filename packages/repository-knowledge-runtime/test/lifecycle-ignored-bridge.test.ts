import { execFile } from "node:child_process";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  applyKnowledgeInstructionBridgePlan,
  createKnowledgeInstructionBridgePlan,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { verifyConvergenceLifecycle } from "../src/lifecycle-final.js";
import { nextLifecyclePlan } from "../src/lifecycle-next-plan.js";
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

// ADR-0922: the state an earlier Lervo left: the record is committed, its CLAUDE.md is ignored.
// ADR-0708: the view keeps the removal in its working tree, and harvest proposes it.
it("removes the record of an ignored CLAUDE.md, then plans no bridge again", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  const plan = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: f.root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan,
    approvedOperationId: plan.operationId,
    approvedHash: plan.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const claude = await readFile(resolve(f.root, "CLAUDE.md"), "utf8");
  const ignored = await readFile(resolve(f.root, ".gitignore"), "utf8").catch(() => "");
  await writeFile(resolve(f.root, ".gitignore"), `${ignored}\nCLAUDE.md\n`);
  await git(f.root, "add", "-A");
  await git(f.root, "commit", "-m", "leave a record without its target");
  const head = await git(f.root, "rev-parse", "HEAD");

  const state = async () =>
    obligationInput(
      "kconv_ignored_bridge",
      await discoverConvergenceBaseline(f.root, f.events, f.artifacts),
    );
  const context = seamContext(f.storage);
  expect(await verifyConvergenceLifecycle(context, await state(), () => undefined)).toMatchObject({
    failureCode: null,
    nextStage: "lifecycle_verification",
  });

  await expect(access(resolve(f.root, plan.bridgeRecordPath))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await git(f.root, "rev-parse", "HEAD")).toBe(head);
  expect(await readFile(resolve(f.root, "CLAUDE.md"), "utf8")).toBe(claude);
  const next = await nextLifecyclePlan(context, await state());
  expect(next === null || !("target" in next)).toBe(true);
});
