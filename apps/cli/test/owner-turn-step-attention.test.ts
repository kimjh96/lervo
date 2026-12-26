// pli_3f687473: a failed step of the owner-turn work is shown, never only `unavailable`.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readOwnerTurnStepFailures } from "@lervo/repository-knowledge-runtime";
import { expect, it, onTestFinished } from "vitest";

import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const observedAt = new Date("2026-12-26T09:30:00.000Z");

async function keepRecord(root: string, record: string) {
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(resolve(root, ".lervo/state/knowledge/owner-turn-steps.json"), record, {
    mode: 0o600,
  });
}

const FAILED_SCOPE = JSON.stringify({
  schemaVersion: 1,
  steps: {
    rule_scope: {
      code: "private_record_too_large: 65,900 bytes",
      firstAt: "2026-12-26T09:00:00.000Z",
      lastAt: "2026-12-26T09:20:00.000Z",
      failures: 3,
    },
  },
});

async function reportOf(record: string) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-attention-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await keepRecord(root, record);
  return createOperatingAttentionReport({
    projectId: "prj_0123456789abcdef",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    ownerTurnStepFailures: await readOwnerTurnStepFailures(root),
    observedAt,
  });
}

it("names the step, its code, since when, and how often", async () => {
  const report = await reportOf(FAILED_SCOPE);
  expect(report.items).toEqual([
    expect.objectContaining({
      kind: "owner_turn_step_failed",
      step: "rule_scope",
      code: "private_record_too_large: 65,900 bytes",
      firstAt: "2026-12-26T09:00:00.000Z",
      since: "2026-12-26T09:20:00.000Z",
      ageSeconds: 1_800,
      failures: 3,
      requiresUserAction: false,
      blocking: false,
    }),
  ]);
  expect(formatOperatingAttention(report)).toContain(
    "rule_scope · private_record_too_large: 65,900 bytes · failed 3 times",
  );
});

it("says the failures are unknown when their record does not read", async () => {
  const report = await reportOf("{ torn");
  expect(report.items).toEqual([
    expect.objectContaining({
      kind: "detached_run_record_unreadable",
      worker: "owner_turn_work",
      path: ".lervo/state/knowledge/owner-turn-steps.json",
      reason: "file",
    }),
  ]);
});

it("reaches the repository's attention report", async () => {
  const { root } = await repository();
  await keepRecord(root, FAILED_SCOPE);
  const { items } = await inspectOperatingAttention({ repositoryRoot: root });
  expect(items.filter((item) => item.kind === "owner_turn_step_failed")).toEqual([
    expect.objectContaining({ step: "rule_scope", failures: 3 }),
  ]);
});
