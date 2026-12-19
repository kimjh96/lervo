import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";
import { afterEach, expect, it, vi } from "vitest";

// One stop that ended an hour ago, which no prepared turn reported while it lasted.
const ended = vi.hoisted(() => {
  const until = new Date(Date.now() - 3_600_000);
  return { since: new Date(until.getTime() - 7_200_000).toISOString(), until: until.toISOString() };
});
vi.mock("../src/repository-health-events.js", async (original) => {
  const actual = await original<typeof import("../src/repository-health-events.js")>();
  const stage = (seq: number, at: string, state: string) =>
    ({
      type: "repository.knowledge.stage.recorded",
      seq,
      occurredAt: at,
      schemaVersion: 1,
      payload: { obligationId: "one", state, failureCode: "knowledge_verification_failed" },
    }) as unknown as EventEnvelope;
  return {
    ...actual,
    readHealthEventHistoryIncrementally: vi.fn(() => ({
      complete: true,
      events: [stage(1, ended.since, "attention_required"), stage(2, ended.until, "current")],
    })),
  };
});

const { prefetchRepositoryHealth } = await import("../src/repository-health-prefetch.js");
const { inspectOperatingAttention } = await import("../src/operating-attention-inspection.js");

let root: string | undefined;
afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

const unshown = async (cachedSourcesOnly: boolean) =>
  (await inspectOperatingAttention({ repositoryRoot: root!, cachedSourcesOnly })).items.filter(
    (item) => item.kind === "knowledge_stop_unshown",
  );

// ADR-0852 decision 7 through the paths that run it: the health prefetch records the window, the
// background projection shows it without marking it, and only the owner-facing read marks it.
it("records an unshown stop at prefetch and shows it once to the owner-facing read", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-unshown-wiring-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unshownwiring" }));
  await (await openProjectStorage(root)).close();
  expect(await unshown(false)).toEqual([]);

  await prefetchRepositoryHealth(root);
  expect(await unshown(true)).toMatchObject([{ since: ended.since, until: ended.until }]);
  expect(await unshown(true)).toHaveLength(1);
  expect(await unshown(false)).toMatchObject([{ since: ended.since, until: ended.until }]);
  expect(await unshown(false)).toEqual([]);
  await prefetchRepositoryHealth(root);
  expect(await unshown(false)).toEqual([]);
}, 60_000);
