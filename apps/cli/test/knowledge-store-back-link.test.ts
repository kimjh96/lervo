// The back-link step against a real knowledge store: the view it writes in is a worktree of its
// own under the checkout, so what belongs to the checkout and what belongs to the view differ.
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { canonicalJson } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runBackLinkStep } from "../../../packages/repository-knowledge-runtime/src/back-link-step.js";
import { runDecisionComparisonStep } from "../../../packages/repository-knowledge-runtime/src/decision-comparison-step.js";
import { convergenceDelegationPlanHash } from "../../../packages/repository-knowledge-runtime/src/delegation-contract.js";
import { listFreshnessCandidates } from "../../../packages/repository-knowledge-runtime/src/freshness-state-store.js";
import { readDocumentProposals } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import {
  retireKnowledgeStoreView,
  syncedKnowledgeStoreView,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-convergence.js";
import { FakeForge, git, storeRepository, write } from "./knowledge-store-fixture.js";

vi.mock(
  "../../../packages/repository-knowledge-runtime/src/instruction-capture-assessment.js",
  async (original) =>
    (
      await import("../../../packages/repository-knowledge-runtime/test/decision-comparison-model.js")
    ).scriptedAssessment(original),
);

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-back-link-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const OLDER = "docs/specs/decisions/0001-wait.md";
const NEWER = "docs/specs/decisions/0002-limit.md";
const LINE = "Amended by: [ADR-0002](0002-limit.md)\n";
const APPLIED = { status: "completed", appliedCount: 1, remaining: false };
const SETTLED = { status: "completed", appliedCount: 0, remaining: false };

function record(title: string, header: string, words: string): string {
  return `# ${title}\n\nStatus: \`accepted\`\n${header}Decision date: 2026-11-01\n\n## Decision\n\n${words}\n${"The decision holds for every repository.\n".repeat(6)}`;
}
const older = record("ADR-0001: Wait", "", "A caller waits ten minutes on every host.");
const newer = (header: string) =>
  record("ADR-0002: Limit", header, "A caller waits one minute on every host.");

function delegation(): string {
  const hash = (digit: string) => `sha256:${digit.repeat(64)}`;
  const role = {
    roleId: "developer",
    version: "1.0.0",
    contractHash: hash("1"),
    profileHash: hash("2"),
    capabilityHash: hash("3"),
  };
  const plan: Parameters<typeof convergenceDelegationPlanHash>[0] = {
    schemaVersion: 1,
    projectId: "prj_store_fixture",
    state: "active",
    parentAgentId: `agt_${"a".repeat(24)}`,
    parentRoleHash: hash("1"),
    roles: { generator: role, reviewer: role, writer: role, integrator: role },
    canonicalRoots: ["docs"],
    normalizationRoots: ["docs"],
    providers: ["codex"],
    verification: [{ suiteId: "repository.default.v1", suiteHash: hash("4") }],
    integrationTarget: {
      ref: "refs/heads/lervo/knowledge-integration",
      repositoryIdentityHash: hash("5"),
    },
    expiresAt: "2099-01-01T00:00:00.000Z",
    resourceCeilings: {
      maximumStages: 4,
      maximumDocuments: 4,
      maximumSourceBytes: 65_536,
      maximumProviderCalls: 4,
    },
  };
  const review = {
    reviewerAgentId: `agt_${"b".repeat(24)}`,
    reviewedAt: "2026-12-01T00:00:00.000Z",
    planHash: convergenceDelegationPlanHash(plan),
  };
  return `${canonicalJson({ ...plan, review })}\n`;
}

async function withStore<T>(
  root: string,
  use: (storage: KnowledgeStoreStorage) => Promise<T>,
): Promise<T> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/** A repository whose knowledge moved to the store, holding two records; `header` is the newer's. */
async function movedRepository(header: string) {
  const root = await storeRepository(roots, { [OLDER]: older, [NEWER]: newer(header) });
  // The fixture's placeholder lineage is not a real one, so nothing could be observed beside it.
  git(root, "rm", "-q", ".lervo/knowledge/source-lineage/ab/lineage.json");
  git(root, "commit", "-qm", "chore: drop the placeholder lineage");
  git(root, "push", "-q", "origin", "main");
  await write(root, ".lervo/knowledge/convergence-delegation.json", delegation());
  await withStore(root, async (storage) => {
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
    git(root, "fetch", "-q", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "-q", "--ff-only", "FETCH_HEAD");
    git(root, "push", "-q", "origin", "HEAD:main");
    git(root, "fetch", "-q", "origin");
  });
  // Every step reads a later time than the one before, as a real one does.
  let clock = Date.parse("2026-12-24T01:00:00.000Z");
  const now = () => new Date((clock += 1_000));
  const storage = await openProjectStorage(root);
  const viewRoot = async () => (await syncedKnowledgeStoreView(storage, now))!.location.viewRoot;
  return {
    root,
    storage,
    /** Two agreeing answers on the one pair take several cycles. */
    compare: async () => {
      const context: Parameters<typeof runDecisionComparisonStep>[0]["context"] = {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now,
      };
      for (let cycle = 0; cycle < 4; cycle += 1)
        await runDecisionComparisonStep({
          context,
          lane: "backlog",
          upgradeWaiting: async () => false,
        });
    },
    step: () => runBackLinkStep({ storage, now, convergence: { state: "current" } }),
    olderInView: async () => readFile(resolve(await viewRoot(), OLDER), "utf8"),
    candidateStates: async () =>
      (await listFreshnessCandidates(await viewRoot())).map((candidate) => candidate.state),
    proposedPaths: () =>
      withStore(root, async (store) =>
        (await readDocumentProposals(store, readKnowledgeStore(store))).map(
          (proposal) => proposal.path,
        ),
      ),
  };
}

describe("back links written in the view of a real knowledge store (ADR-0852 section 7)", () => {
  it(
    "names a compared decision, which the checkout's own comparison store holds",
    { timeout: 120_000 },
    async () => {
      const r = await movedRepository("");
      try {
        await r.compare();
        expect(await r.step()).toEqual(APPLIED);
        expect(await r.olderInView()).toContain(LINE);
        expect(await readFile(resolve(r.root, OLDER), "utf8")).toBe(older);
      } finally {
        await r.storage.close();
      }
    },
  );

  it.each([
    { kind: "declared", header: "Amends: [ADR-0001](0001-wait.md)\n" },
    { kind: "compared", header: "" },
  ])(
    "writes a $kind line again when the view was removed before its harvest",
    { timeout: 120_000 },
    async ({ kind, header }) => {
      const r = await movedRepository(header);
      try {
        if (kind === "compared") await r.compare();
        expect(await r.step()).toEqual(APPLIED);
        await retireKnowledgeStoreView(r.root);

        expect(await r.step()).toEqual(APPLIED);
        expect(await r.olderInView()).toContain(LINE);
        expect(await r.candidateStates()).toEqual(["applied"]);
        // The next step's sync harvests the line, and nothing is written a third time.
        expect(await r.step()).toEqual(SETTLED);
        expect(await r.proposedPaths()).toEqual([OLDER]);
      } finally {
        await r.storage.close();
      }
    },
  );
});
