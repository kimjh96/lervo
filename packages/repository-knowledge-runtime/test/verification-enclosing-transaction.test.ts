// An effect is verified inside its own open transaction (ADR-0484): the suite is told which one, and
// what the suite then says reaches the stage under its own code.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonicalJson } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

const handed: unknown[] = [];
vi.mock("@lervo/verification", () => ({
  runVerificationSuite: vi.fn(
    async (_input: unknown, options: { runnerVariables?: Record<string, string> }) => {
      handed.push(options.runnerVariables);
      return { result: "observed" };
    },
  ),
}));

const { runConvergenceVerificationSuite } = await import("../src/verification-environment.js");
const { applyLifecycleEffect } = await import("../src/lifecycle-effect-hold.js");

const PLAN_ID = `kbridgeplan_${"a".repeat(24)}`;
const roots: string[] = [];
afterEach(async () => {
  handed.splice(0);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-enclosing-transaction-"));
  roots.push(root);
  return root;
}

async function openTransaction(root: string, ownerPid: number): Promise<void> {
  const marker = join(root, ".lervo/state/knowledge/materialization-transaction");
  await mkdir(marker, { recursive: true });
  await writeFile(
    join(marker, "journal.json"),
    `${canonicalJson({
      schemaVersion: 1,
      transactionType: "knowledge_materialization",
      planId: PLAN_ID,
      projectId: "prj_enclosing",
      ownerPid,
      phase: "event_recording",
      publishedCount: 1,
      activeIndex: null,
      operations: [
        {
          path: "README.md",
          action: "create",
          beforeHash: null,
          afterHash: `sha256:${"b".repeat(64)}`,
        },
      ],
    })}\n`,
  );
}

it("tells the suite the open transaction it runs inside, and only this process's own", async () => {
  const root = await repository();
  const input = { suite: {}, repositoryRoot: root } as unknown as Parameters<
    typeof runConvergenceVerificationSuite
  >[0];
  await runConvergenceVerificationSuite(input, {}, {});
  await openTransaction(root, process.pid);
  await runConvergenceVerificationSuite(input, {}, {});
  await openTransaction(root, process.ppid);
  await runConvergenceVerificationSuite(input, {}, {});
  expect(handed).toEqual([{}, { LERVO_KNOWLEDGE_TRANSACTION: `${process.pid}:${PLAN_ID}` }, {}]);
});

it("keeps the code and evidence of a failure that names itself, and wraps only the rest", async () => {
  const root = await repository();
  const applying = (failure: Error) =>
    applyLifecycleEffect({
      repositoryRoot: root,
      writes: new Map([["CLAUDE.md", null]]),
      notice: { effect: "instruction_bridge", planId: PLAN_ID, reason: "r", crossCheck: "c" },
      generated: true,
      apply: async () => {
        throw failure;
      },
      assertCurrent: async () => undefined,
    } as never);

  const dependencyHash = `sha256:${"c".repeat(64)}`;
  const timedOut = Object.assign(new Error("suite"), {
    code: "knowledge_verification_timed_out",
    dependencyHash,
  });
  await expect(applying(timedOut)).rejects.toMatchObject({
    code: "knowledge_verification_timed_out",
    dependencyHash,
  });
  const disk = Object.assign(new Error("disk"), { code: "ENOSPC" });
  await expect(applying(disk)).rejects.toMatchObject({
    code: "knowledge_apply_failed",
    cause: disk,
  });
});
