import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { recordKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it } from "vitest";

import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";
import { readRepositoryHealth } from "../src/repository-health-reader.js";

const PROJECT_ID = "prj_reobservation";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A repository whose last full cycle ended 54 minutes ago, as measured on the installed release. */
async function repositoryWaitingForOthers() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-reobservation-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT_ID }));
  await (await openProjectStorage(root)).close();
  const path = resolve(root, ".lervo/state/knowledge/maintenance-observation.json");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 1,
      projectId: PROJECT_ID,
      observedAt: new Date(Date.now() - 54 * 60_000).toISOString(),
      verifiedAt: null,
      ownerGeneration: null,
      ownerHostHash: null,
      source: "worker",
      status: {
        transport: "ready",
        state: "idle",
        outstanding: 0,
        oldestAgeMilliseconds: null,
        activeStage: null,
        reason: null,
        debtCounts: { canonicalization: 0, normalization: 0, lifecycle: 0, historical: 0 },
        lastVerifiedCurrency: null,
      },
    }),
    { mode: 0o600 },
  );
  return root;
}

const resident = (root: string, state: "running" | "stopped") =>
  recordKnowledgeResidentHealth({ repositoryRoot: root, workerId: "resident", state });

async function convergence(root: string, readAfterMinutes = 0) {
  const { revision } = await prefetchRepositoryHealth(root);
  const now = new Date(Date.now() + readAfterMinutes * 60_000);
  return (await readRepositoryHealth({ root, now, repositoryRevision: revision })).measures
    .convergence;
}

it("shows the state and its time while a live resident waits for other repositories", async () => {
  const root = await repositoryWaitingForOthers();
  await resident(root, "running");
  const started = Date.now();
  const measure = await convergence(root);
  expect(measure).toMatchObject({
    // The empty queue is known; whether the repository changed since the last scan is not.
    coverage: "partial",
    reason: "repository_scan_pending",
    value: { state: "idle" },
  });
  expect(Date.parse(measure.observedAt!)).toBeGreaterThanOrEqual(started);
}, 60_000);

it("stays unknown for a resident that stopped and for one that no longer refreshes", async () => {
  const root = await repositoryWaitingForOthers();
  await resident(root, "stopped");
  expect(await convergence(root)).toMatchObject({
    status: "unknown",
    value: null,
    reason: "resident_observation_missing",
  });

  // A hung resident keeps its process but refreshes nothing, so its last projection expires.
  await resident(root, "running");
  expect(await convergence(root)).toMatchObject({ value: { state: "idle" } });
  expect(await convergence(root, 21)).toMatchObject({ status: "unknown", value: null });
}, 60_000);
