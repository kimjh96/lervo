import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
  const stored = [stage(1, ended.since, "attention_required"), stage(2, ended.until, "current")];
  return {
    ...actual,
    readHealthEventHistoryIncrementally: vi.fn((_key: string, _events: unknown, now: Date) =>
      actual.readHealthEventHistory(
        { list: ({ afterSeq = 0 } = {}) => stored.filter((item) => item.seq > afterSeq) },
        now,
      ),
    ),
  };
});

const { prefetchRepositoryHealth } = await import("../src/repository-health-prefetch.js");
const { inspectOperatingAttention } = await import("../src/operating-attention-inspection.js");
const { readFindReplaySummary } = await import("../src/find-replay.js");
const { UNSHOWN_STOPS_PATH } = await import("../src/knowledge-stop-unshown-attention.js");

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

// Orin on #1923: a record path that cannot be replaced threw out of every prefetch, so the learned
// notice and the Find replay after it never ran. Its failure is now returned, the later steps run,
// and the owner read shows the record as unreadable, naming what to check.
it("runs the steps after a record it cannot write, returns the failure, and shows it", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-unshown-wiring-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unshownwiring" }));
  await (await openProjectStorage(root)).close();
  await mkdir(resolve(root, UNSHOWN_STOPS_PATH, "kept"), { recursive: true });

  const { failure } = await prefetchRepositoryHealth(root);
  expect(failure).toBeInstanceOf(Error);
  expect(await readFindReplaySummary(root)).not.toBeNull();
  const items = (
    await inspectOperatingAttention({ repositoryRoot: root, cachedSourcesOnly: false })
  ).items;
  expect(items.filter((item) => item.kind.startsWith("knowledge_stop_unshown"))).toMatchObject([
    {
      kind: "knowledge_stop_unshown_unreadable",
      reason: "file",
      instruction: expect.stringContaining(`check that ${UNSHOWN_STOPS_PATH} is a file`),
    },
  ]);
}, 60_000);
