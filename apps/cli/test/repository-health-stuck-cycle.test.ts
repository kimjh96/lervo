import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  acquireFullCycleAdmission,
  startAutonomousKnowledgeWorker,
  type AutonomousKnowledgeWorkerInput,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";
import { readRepositoryHealth } from "../src/repository-health-reader.js";

const PROJECT_ID = "prj_stuck_cycle";
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-stuck-cycle-"));
  // The hold store, provider state and admission live here, never in the developer's home.
  vi.stubEnv("HOME", directory);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(directory, "state"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A committed repository whose last full cycle ended three days ago. */
async function repository() {
  const root = resolve(directory, "repository");
  await mkdir(root);
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT_ID }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@l.invalid", ...args]);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const path = resolve(root, ".lervo/state/knowledge/maintenance-observation.json");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 1,
      projectId: PROJECT_ID,
      observedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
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

/**
 * Runs the real resident until `standing` answers when it came to stand, then returns when two later
 * health refreshes say convergence was observed.
 */
async function observedWhileStanding(
  root: string,
  options: Partial<AutonomousKnowledgeWorkerInput>,
  standing: () => number | null,
  release: () => void | Promise<void>,
) {
  const storage = await openProjectStorage(root);
  const observed: number[] = [];
  const stop = startAutonomousKnowledgeWorker({
    storage,
    workerId: "resident",
    provider: "claude",
    executable: resolve(directory, "no-such-cli"),
    admissionDirectory: resolve(directory, "admission"),
    subscribe: () => () => undefined,
    projectionMaximumAgeMilliseconds: 500,
    onFailure: () => undefined,
    ...options,
    refreshHealth: async (movedAt) => {
      const stood = standing();
      const {
        repository: { revision },
      } = await prefetchRepositoryHealth(root, movedAt);
      if (stood === null || Date.now() - stood < 100) return;
      const { measures } = await readRepositoryHealth({
        root,
        now: new Date(),
        repositoryRevision: revision,
      });
      observed.push(Date.parse(measures.convergence.observedAt!));
    },
  });
  try {
    await vi.waitFor(() => expect(observed.length).toBeGreaterThanOrEqual(2), {
      timeout: 40_000,
      interval: 50,
    });
    return observed.slice(0, 2) as [number, number];
  } finally {
    await release();
    await stop();
    await storage.close();
  }
}

function stuckStep() {
  let at: number | null = null;
  let release!: () => void;
  const ended = new Promise<void>((done) => (release = done));
  const run = async () => {
    at ??= Date.now();
    await ended;
  };
  return { run, release, since: () => at };
}

it.each(["the continuity turn", "a step of the full cycle"])(
  "lets convergence age while %s is stuck, however often health is refreshed",
  async (where) => {
    const root = await repository();
    const stuck = stuckStep();
    const turn = async () => {
      await stuck.run();
      return { status: "reconciled", state: { nextReconcileAt: null } };
    };
    const [first, second] = await observedWhileStanding(
      root,
      where === "the continuity turn"
        ? {
            continuity: {
              inputPaths: () => [],
              turn,
            } as unknown as NonNullable<AutonomousKnowledgeWorkerInput["continuity"]>,
          }
        : { applyOwnerStatedInstructions: stuck.run },
      stuck.since,
      stuck.release,
    );
    // The age counts from the last boundary before the stuck step, so 20 minutes later it expires.
    expect(first).toBeLessThanOrEqual(stuck.since()!);
    expect(second).toBe(first);
  },
  60_000,
);

it("keeps convergence observed while the cycle waits for another repository's", async () => {
  const root = await repository();
  const other = await acquireFullCycleAdmission({
    repositoryRoot: resolve(directory, "other"),
    directory: resolve(directory, "admission"),
    signal: new AbortController().signal,
  });
  const started = Date.now();
  const [first, second] = await observedWhileStanding(
    root,
    {},
    () => started,
    () => other.release(),
  );
  expect(second).toBeGreaterThan(first);
}, 60_000);
