// Under store authority the freshness cycle runs in the knowledge store view, so health reads the
// freshness sources there and judges them by the view's HEAD (pli_c55b8f9a). The checkout's own
// copies stopped at the move to store and never age out of `freshness_sources_missing_or_stale`.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { DOCUMENT_LIFECYCLE_RECORD_PATH } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
import { observeHealthFreshnessSource } from "../src/repository-health-freshness-source.js";
import { expireHealthFreshness } from "../src/repository-health-freshness.js";
import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";
import { REPOSITORY_HEALTH_PATH } from "../src/repository-health-reader.js";
import { FakeForge, git, storeRepository, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-health-view-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A store-authority checkout with its cleanup merged and its view registered; the view's root. */
async function viewed(root: string): Promise<string> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    git(root, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
    return (await syncKnowledgeStoreView(root, storage)).viewRoot;
  } finally {
    await storage.close();
  }
}

/** The freshness stage's two state files, as a cycle at `at` against `revision` leaves them. */
async function freshnessState(
  root: string,
  input: { revision: string; at: Date; stale: number; cycleStale: number },
): Promise<void> {
  const at = input.at.toISOString();
  await write(
    root,
    ".lervo/state/knowledge/document-staleness.json",
    `${JSON.stringify({
      schemaVersion: 1,
      coordinate: `sha256:${"0".repeat(64)}`,
      report: {
        kind: "document_staleness.report",
        evaluator: "lervo.document-staleness.v1",
        coverage: "complete",
        status: "observed",
        currentRevision: input.revision,
        evaluatedAt: at,
        counts: { stale: input.stale, evaluated: 10, unevaluated: 2, unknown: 0 },
      },
    })}\n`,
  );
  await write(
    root,
    ".lervo/state/knowledge/freshness-cycle.json",
    `${JSON.stringify({
      schemaVersion: 1,
      observationKey: null,
      findingsDigest: null,
      firstSeen: {},
      budget: { day: "", tokensUsed: 0, attempts: 0, verified: 0 },
      summary: {
        staleCount: input.cycleStale,
        safetyCount: 0,
        firstSafetyPath: null,
        awaitingReviewCount: 0,
        appliedRecentPaths: [],
        blocked: false,
      },
      lastCycleAt: at,
    })}\n`,
  );
}

/** The lifecycle record an evaluation at `revision` leaves, with `current` documents in effect. */
async function lifecycleState(root: string, revision: string, current: number): Promise<void> {
  await write(
    root,
    DOCUMENT_LIFECYCLE_RECORD_PATH,
    `${JSON.stringify({
      schemaVersion: 1,
      kind: "document_lifecycle.record",
      revision,
      documents: {},
      unknownCommands: [],
      cadence: { day: "", assessed: 0 },
      fence: null,
      summary: {
        states: {
          current,
          suspect: 0,
          refreshed: 0,
          partially_superseded: 0,
          superseded: 0,
          archived: 0,
          retired: 0,
        },
        suspects: { mechanical: 0, provider: 0, cadence: 0, unknown: 0 },
        resolution: { deterministic: 0, mechanical: 0, provider: 0 },
        cadence: { periodDays: 14, perDay: 1, assessedToday: 0, unassessed: 0, remainingDays: 0 },
      },
    })}\n`,
  );
}

it("reads freshness from the view the cycle writes and judges it by the view's HEAD", async () => {
  const root = await storeRepository(roots);
  const viewRoot = await viewed(root);
  // Health projects nothing without the checkout's event store.
  await (await openProjectStorage(root)).close();
  const checkoutHead = git(root, "rev-parse", "HEAD").trim();
  const viewHead = git(viewRoot, "rev-parse", "HEAD").trim();
  // The view's base is a commit the store builds, never the checkout's HEAD.
  expect(viewHead).not.toBe(checkoutHead);
  const now = Date.now();
  // The checkout's copies stopped three days ago, when the stage moved into the view.
  await freshnessState(root, {
    revision: checkoutHead,
    at: new Date(now - 3 * 86_400_000),
    stale: 90,
    cycleStale: 90,
  });
  await freshnessState(viewRoot, {
    revision: viewHead,
    at: new Date(now - 3_600_000),
    stale: 3,
    cycleStale: 2,
  });
  await lifecycleState(root, checkoutHead, 90);
  await lifecycleState(viewRoot, viewHead, 12);

  await prefetchRepositoryHealth(root);

  const health = JSON.parse(await readFile(resolve(root, REPOSITORY_HEALTH_PATH), "utf8"));
  const freshness = health.measures.freshness;
  expect(freshness.reason).toBeNull();
  expect(freshness.coverage).toBe("complete");
  expect(freshness.value).toMatchObject({ stale: 2, cycleStale: 2, verificationDue: 3 });
  expect(freshness.value.lifecycle).toMatchObject({ current: 12 });
  // It names the files it read, from the checkout and without a host path.
  expect(freshness.source).toEqual([
    ".lervo/state/knowledge/store-view/tree/.lervo/state/knowledge/document-staleness.json",
    ".lervo/state/knowledge/store-view/tree/.lervo/state/knowledge/freshness-cycle.json",
  ]);
});

it("refuses a view the checkout's HEAD moved past since its last sync", async () => {
  const root = await storeRepository(roots);
  const viewRoot = await viewed(root);
  await (await openProjectStorage(root)).close();
  const viewHead = git(viewRoot, "rev-parse", "HEAD").trim();
  expect(git(viewRoot, "rev-parse", "HEAD^").trim()).toBe(git(root, "rev-parse", "HEAD").trim());
  // Main advances while convergence is starved: the checkout commits and the view never syncs.
  git(root, "commit", "--quiet", "--allow-empty", "-m", "advance the checkout");
  await freshnessState(viewRoot, {
    revision: viewHead,
    at: new Date(Date.now() - 3_600_000),
    stale: 0,
    cycleStale: 4,
  });

  await prefetchRepositoryHealth(root);

  const health = JSON.parse(await readFile(resolve(root, REPOSITORY_HEALTH_PATH), "utf8"));
  const freshness = health.measures.freshness;
  expect(freshness.reason).toBe("freshness_view_behind_head");
  expect(freshness.coverage).toBe("partial");
  // The older base's evaluation is not reported as the current one.
  expect(freshness.value).toMatchObject({ verificationDue: null, evaluated: null });
  // What the last cycle recorded stays, with its own time.
  expect(freshness.value).toMatchObject({ stale: 4, cycleStale: 4 });
  // The reason outlives the cycle's own expiry, so an unknown measure still says why.
  expect(expireHealthFreshness(freshness, new Date(Date.now() + 2 * 86_400_000))).toMatchObject({
    status: "unknown",
    reason: "freshness_view_behind_head",
  });
});

it("counts a view as behind when Git cannot read a commit it is judged by", async () => {
  const root = await storeRepository(roots);
  const viewRoot = await viewed(root);
  const observed = async () => (await observeHealthFreshnessSource(root, new Date())).viewBehind;
  const checkoutBranch = git(root, "symbolic-ref", "HEAD").trim();
  const viewHead = git(viewRoot, "rev-parse", "HEAD").trim();
  const unborn = () => git(root, "symbolic-ref", "HEAD", "refs/heads/lervo-test-unborn");
  expect(await observed()).toBe(false);

  // The checkout's branch has no commit yet, so its HEAD names none.
  unborn();
  expect(await observed()).toBe(true);
  git(root, "symbolic-ref", "HEAD", checkoutBranch);

  // The view's HEAD has no parent, so the commit of its last sync cannot be read.
  const parentless = git(viewRoot, "commit-tree", "HEAD^{tree}", "-m", "no parent").trim();
  git(viewRoot, "update-ref", "--no-deref", "HEAD", parentless);
  expect(await observed()).toBe(true);

  // Neither can be read: two missing commits are not one same commit.
  unborn();
  expect(await observed()).toBe(true);

  git(root, "symbolic-ref", "HEAD", checkoutBranch);
  git(viewRoot, "update-ref", "--no-deref", "HEAD", viewHead);
  expect(await observed()).toBe(false);
});
