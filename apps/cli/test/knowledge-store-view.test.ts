import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  canonicalJson,
  sha256,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";
import {
  applyCommittedKnowledgeEffect,
  applyKnowledgeStoreMigration,
  inspectSetAsidePrivateRecords,
  knowledgeEffectPreflight,
  planKnowledgeStoreMigration,
  readKnowledgeContent,
  readKnowledgeOwnerWriteRoute,
  readKnowledgeStore,
  readKnowledgeStoreViewSkips,
  withDocumentFreshnessOwnerLock,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runConvergenceByWriteRoute } from "../../../packages/repository-knowledge-runtime/src/convergence-write-route.js";
import {
  DEFAULT_KNOWLEDGE_SUITE_ID,
  DEFAULT_KNOWLEDGE_SUITE_PATH,
  ensureDefaultKnowledgeSuite,
  loadConvergenceSuite,
} from "../../../packages/repository-knowledge-runtime/src/default-knowledge-suite.js";
import { routeVerifiedFreshness } from "../../../packages/repository-knowledge-runtime/src/freshness-store-proposal.js";
import {
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposals,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import { lintKnowledgeAuthorityAgreement } from "../../../packages/repository-knowledge-runtime/src/knowledge-authority-agreement.js";
import { readKnowledgeItemPaths } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-item-paths.js";
import {
  retireKnowledgeStoreView,
  runConvergenceInKnowledgeStoreView,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-convergence.js";
import { convergenceDelegationPlanHash } from "../../../packages/repository-knowledge-runtime/src/delegation-contract.js";
import {
  harvestKnowledgeStoreView,
  planKnowledgeStoreViewHarvest,
  writeKnowledgeStoreViewHarvest,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-harvest.js";
import { documentFreshnessAttentionSources } from "../../../packages/repository-knowledge-runtime/src/freshness-review.js";
import {
  emptyFreshnessCycleState,
  readFreshnessCandidate,
  writeFreshnessCandidate,
  writeFreshnessCycleState,
} from "../../../packages/repository-knowledge-runtime/src/freshness-state-store.js";
import { runDocumentFreshnessCycleByWriteRoute } from "../../../packages/repository-knowledge-runtime/src/freshness-write-route.js";
import {
  knowledgeStoreViewLocation,
  knowledgeStoreViewOf,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-location.js";
import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
import { runAutonomousKnowledgeWorker } from "../../../packages/repository-knowledge-runtime/src/worker.js";
// @ts-expect-error The verification scripts are plain ESM.
import { observeRepositoryChange } from "../../../scripts/distribution/changed-verification/git-changes.mjs";
import { readDocumentFreshnessAttention } from "../src/document-freshness-attention.js";
import { runKnowledgeFreshness } from "../src/knowledge-freshness-command.js";
import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import { readKnowledgeStoreViewAttention } from "../src/knowledge-store-view-attention.js";
import { FakeForge, git, rulePath, storeRepository, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-store-view-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const RECORD = ".lervo/knowledge/document-normalizations/ab/knormdoc_ab0000000000000000000000.yaml";
const record = (version: string) =>
  `schemaVersion: 1\nsourcePath: docs/guide.md\noutputs:\n  - path: docs/guide.md\nversion: ${version}\n`;
const GUIDE = "# Guide\n\nOld first line.\n\nOld second line.\n";
const LAYOUT = ".lervo/knowledge/document-layout.yaml";
const LAYOUT_MOVED = "docs/guides/guide.md";
const GUIDE_MOVE = new Map([
  ["docs/guide.md", null],
  [LAYOUT_MOVED, sha256(GUIDE)],
]);
const BRIDGE = ".lervo/knowledge/instruction-bridges/claude.json";
const now = () => new Date("2026-12-02T09:00:00.000Z");

const INTEGRATION_REF = "refs/heads/lervo/knowledge-integration";

/** A reviewed convergence delegation, as the parent agent bound it. */
function delegation(): string {
  const hash = (digit: string) => `sha256:${digit.repeat(64)}`;
  const binding = {
    roleId: "developer",
    version: "1.0.0",
    contractHash: hash("1"),
    profileHash: hash("2"),
    capabilityHash: hash("3"),
  };
  const plan = {
    schemaVersion: 1 as const,
    projectId: "prj_store_fixture",
    state: "active" as const,
    parentAgentId: `agt_${"a".repeat(24)}`,
    parentRoleHash: hash("1"),
    roles: { generator: binding, reviewer: binding, writer: binding, integrator: binding },
    canonicalRoots: ["docs"],
    normalizationRoots: ["docs"],
    providers: ["codex" as const],
    verification: [{ suiteId: "repository.default.v1", suiteHash: hash("4") }],
    integrationTarget: { ref: INTEGRATION_REF, repositoryIdentityHash: hash("5") },
    expiresAt: "2099-01-01T00:00:00.000Z",
    resourceCeilings: {
      maximumStages: 4,
      maximumDocuments: 4,
      maximumSourceBytes: 65_536,
      maximumProviderCalls: 4,
    },
  };
  return `${canonicalJson({
    ...plan,
    review: {
      reviewerAgentId: `agt_${"b".repeat(24)}`,
      reviewedAt: "2026-12-01T00:00:00.000Z",
      planHash: convergenceDelegationPlanHash(plan),
    },
  })}\n`;
}

/** A repository whose knowledge moved to the store, by default with its cleanup merged. */
async function moved(options: { cleanup?: boolean; scannable?: boolean } = {}): Promise<string> {
  const root = await storeRepository(roots, { "docs/guide.md": GUIDE, [RECORD]: record("1") });
  if (options.scannable === true) {
    // The fixture's lineage file is no valid artifact, so a convergence scan would refuse it.
    git(root, "rm", "--quiet", "-r", ".lervo/knowledge/source-lineage");
    await write(root, "AGENTS.md", "# Agents\n");
    git(root, "add", "AGENTS.md");
    git(root, "commit", "--quiet", "-m", "chore: make the repository scannable");
    git(root, "push", "--quiet", "origin", "main");
  }
  await write(root, ".lervo/knowledge/convergence-delegation.json", delegation());
  const forge = new FakeForge();
  await withStore(root, async (storage) => {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge,
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    if (options.cleanup === false) return;
    git(root, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
  });
  return root;
}

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

const sync = (root: string) => withStore(root, (store) => syncKnowledgeStoreView(root, store));
const harvest = (root: string) =>
  withStore(root, async (store) =>
    harvestKnowledgeStoreView({ location: await sync(root), storage: store, now }),
  );
const harvestOnly = (root: string, location: Awaited<ReturnType<typeof sync>>) =>
  withStore(root, (store) => harvestKnowledgeStoreView({ location, storage: store, now }));
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

async function proposals(root: string) {
  return withStore(root, async (store) =>
    Promise.all(
      (await readDocumentProposals(store, readKnowledgeStore(store))).map(async (proposal) => ({
        ...proposal,
        text:
          proposal.contentHash === null
            ? null
            : new TextDecoder().decode(await readKnowledgeContent(store, proposal.contentHash)),
      })),
    ),
  );
}

/** Another checkout's proposal for the guide on the same commit, written straight to the store. */
async function storeProposal(root: string, text: string): Promise<void> {
  await withStore(root, async (store) => {
    const theirs = new TextEncoder().encode(text);
    await store.artifacts.put(theirs);
    await store.artifacts.put(new TextEncoder().encode(GUIDE));
    const itemId = documentProposalItemId("docs/guide.md", sha256(GUIDE));
    const encoded = encodeDocumentProposal({
      schemaVersion: 1,
      path: "docs/guide.md",
      baseHash: sha256(GUIDE),
      contentHash: sha256(theirs),
      checkoutDigest: sha256("another checkout"),
      kinds: ["canonicalization"],
    });
    await writeKnowledge(store, {
      request: {
        requestId: `kwr_${sha256(text).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(store).version,
        afterRequestIds: [],
        changes: [{ itemId, kind: "document_proposal", contentHash: sha256(encoded) }],
      },
      contents: new Map([[sha256(encoded), encoded]]),
      writer: "local",
    });
  });
}

describe("convergence under store authority", () => {
  it("builds its view from the store, as the repository would hold it, and never writes the checkout", async () => {
    const root = await moved();
    const head = git(root, "rev-parse", "HEAD");
    // An uncommitted edit stays out of the view: proposals are based on committed bytes only.
    await writeFile(join(root, "docs/guide.md"), "# Guide\n\nA local edit.\n");
    const location = await sync(root);
    expect(await readFile(join(location.viewRoot, RECORD), "utf8")).toBe(record("1"));
    expect(await exists(join(location.viewRoot, rulePath))).toBe(true);
    expect(await readFile(join(location.viewRoot, "docs/guide.md"), "utf8")).toBe(GUIDE);
    expect(
      await readFile(join(location.viewRoot, ".lervo/knowledge/policy.yaml"), "utf8"),
    ).toContain("authority: repository");
    expect(await exists(join(root, RECORD))).toBe(false);
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "status", "--porcelain")).toBe(" M docs/guide.md\n");
    // The view runs under the parent's review, byte for byte; it records no other delegation.
    expect(
      await readFile(join(location.viewRoot, ".lervo/knowledge/convergence-delegation.json")),
    ).toEqual(await readFile(join(root, ".lervo/knowledge/convergence-delegation.json")));
    expect(git(root, "rev-parse", "--verify", INTEGRATION_REF).trim()).toBe(
      git(location.viewRoot, "rev-parse", "HEAD").trim(),
    );
    // Every writer in the view, including one in a canonical workspace under its state, writes
    // the view's bytes; only harvest writes the store.
    const workspace = join(
      location.viewRoot,
      ".lervo/state/knowledge/convergence-workspaces/a/worker",
    );
    await mkdir(join(workspace, ".lervo"), { recursive: true });
    await writeFile(
      join(workspace, ".lervo/project.yaml"),
      await readFile(join(location.viewRoot, ".lervo/project.yaml")),
    );
    for (const path of [location.viewRoot, workspace]) {
      expect(await knowledgeStoreViewOf(path)).not.toBeNull();
      expect(await readKnowledgeOwnerWriteRoute(path)).toEqual({ route: "view" });
    }
    expect(await readKnowledgeOwnerWriteRoute(root)).toEqual({ route: "store" });
    expect(await lintKnowledgeAuthorityAgreement(location.viewRoot)).toEqual([]);
    // The base's own changes, such as the policy, are never harvested.
    expect(await harvestOnly(root, location)).toEqual({ status: "unchanged" });
  });

  it("gives a verification the view's last base, not the commit the view was made at", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    expect(await observeRepositoryChange(viewRoot)).toEqual({
      base: git(viewRoot, "rev-parse", "HEAD").trim(),
      paths: [],
    });
    await write(root, "docs/other.md", "# Other\n\nMerged after the view was made.\n");
    git(root, "add", "docs/other.md");
    git(root, "commit", "--quiet", "-m", "docs: add another document");
    await sync(root);
    const base = git(viewRoot, "rev-parse", "HEAD").trim();
    expect(await readFile(join(viewRoot, "docs/other.md"), "utf8")).toContain("Merged after");
    await writeFile(join(viewRoot, "docs/guide.md"), "# Guide\n\nNormalized.\n");
    git(viewRoot, "commit", "--quiet", "-am", "docs: normalize");
    expect(await observeRepositoryChange(viewRoot)).toEqual({ base, paths: ["docs/guide.md"] });
  });

  it("stores a verified change as one proposal and one item, and proposes it only once", async () => {
    const root = await moved();
    const location = await sync(root);
    const rewritten = "# Guide\n\nNew first line.\n\nOld second line.\n";
    await writeFile(join(location.viewRoot, "docs/guide.md"), rewritten);
    await writeFile(join(location.viewRoot, RECORD), record("2"));
    const extra = ".lervo/knowledge/source-lineage/cd/lineage.json";
    await write(location.viewRoot, extra, '{"lineage":2}\n');
    expect(await harvestOnly(root, location)).toMatchObject({
      status: "stored",
      proposals: 1,
      items: 2,
      skipped: 0,
    });
    const [proposal] = await proposals(root);
    expect(proposal).toMatchObject({
      path: "docs/guide.md",
      baseHash: sha256(GUIDE),
      kinds: ["normalization"],
      text: rewritten,
    });
    await withStore(root, async (store) => {
      const ledger = readKnowledgeStore(store);
      const paths = await readKnowledgeItemPaths(store, ledger);
      expect([...paths.values()]).toEqual(expect.arrayContaining([RECORD, extra]));
      expect(
        store.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
          .map((event) => event.payload),
      ).toEqual([
        expect.objectContaining({
          kind: "normalization",
          state: "stored",
          documentPathDigest: sha256("docs/guide.md"),
        }),
      ]);
    });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
    // The next turn starts from what the store now holds: the view stays, nothing is proposed again.
    const head = git(location.viewRoot, "rev-parse", "HEAD");
    expect(await harvest(root)).toEqual({ status: "unchanged" });
    expect(git(location.viewRoot, "rev-parse", "HEAD")).toBe(head);
    expect(await proposals(root)).toHaveLength(1);
  });

  it("leaves rule files to attention, once per path and content", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, rulePath), "# Rewritten rule\n");
    expect(await harvestOnly(root, location)).toMatchObject({ status: "stored", skipped: 1 });
    const first = await readKnowledgeStoreViewSkips(location);
    expect(first?.skipped.map((skip) => [skip.path, skip.reason])).toEqual([
      [rulePath, "knowledge_store_view_rule_effect"],
    ]);
    await harvestOnly(root, location);
    expect((await readKnowledgeStoreViewSkips(location))?.skipped).toEqual(first?.skipped);
    expect((await readKnowledgeStoreViewAttention(root)).map((issue) => issue.code)).toEqual([
      "knowledge_store_view_rule_effect",
    ]);
    expect(await proposals(root)).toEqual([]);
  });

  it("proposes Lervo's own layout move and bridge update, which land once applied (pli_125217f2)", async () => {
    const root = await moved();
    const location = await sync(root);
    // A layout move: the guide moves into a folder that does not exist yet, as its record says.
    await mkdir(join(location.viewRoot, "docs/guides"), { recursive: true });
    await rename(join(location.viewRoot, "docs/guide.md"), join(location.viewRoot, LAYOUT_MOVED));
    await writeFile(join(location.viewRoot, LAYOUT), "moves:\n  - docs/guides/guide.md\n");
    // A bridge update: the record of the bridge a provider reads by path.
    await write(location.viewRoot, BRIDGE, '{"bridge":2}\n');
    expect(await harvestOnly(root, location)).toMatchObject({
      status: "stored",
      proposals: 4,
      skipped: 0,
    });
    const stored = await proposals(root);
    expect(
      stored.map((proposal) => [proposal.path, proposal.baseHash === null, proposal.text]),
    ).toEqual(
      expect.arrayContaining([
        [LAYOUT, false, "moves:\n  - docs/guides/guide.md\n"],
        [BRIDGE, true, '{"bridge":2}\n'],
        ["docs/guide.md", false, null],
        [LAYOUT_MOVED, true, GUIDE],
      ]),
    );
    await withStore(root, async (store) => {
      expect(
        store.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
          .map((event) => (event.payload as { state: string }).state),
      ).toEqual(["stored", "stored", "stored", "stored"]);
    });
    // Nothing reached the checkout until each proposal is applied.
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
    for (const proposal of stored) {
      const err: string[] = [];
      const io = {
        cwd: root,
        stdin: async () => "",
        stdout: () => undefined,
        stderr: (line: string) => err.push(line),
      };
      expect(
        await runKnowledgeProposal(["apply", documentProposalEventId(proposal.itemId)], io),
        err.join(""),
      ).toBe(0);
    }
    expect(await exists(join(root, "docs/guide.md"))).toBe(false);
    expect(await readFile(join(root, LAYOUT_MOVED), "utf8")).toBe(GUIDE);
    expect(await readFile(join(root, LAYOUT), "utf8")).toBe("moves:\n  - docs/guides/guide.md\n");
    expect(await readFile(join(root, BRIDGE), "utf8")).toBe('{"bridge":2}\n');
  });

  it("applies a lifecycle effect in the detached view and harvests it as proposals", async () => {
    const root = await moved();
    const location = await sync(root);
    // The view is detached by design; the owner's base-branch rule (ADR-0610) never holds it.
    expect(await knowledgeEffectPreflight(location.viewRoot, ["docs/guide.md", LAYOUT_MOVED])).toBe(
      null,
    );
    const effect = await applyCommittedKnowledgeEffect({
      repositoryRoot: location.viewRoot,
      writes: GUIDE_MOVE,
      generated: true,
      notice: {
        effect: "repository_layout",
        planId: "klayout_view",
        reason: "moved 1 document",
        crossCheck: "not required",
      },
      apply: async () => {
        await mkdir(join(location.viewRoot, "docs/guides"), { recursive: true });
        await rename(
          join(location.viewRoot, "docs/guide.md"),
          join(location.viewRoot, LAYOUT_MOVED),
        );
      },
    });
    expect(effect.commit).toEqual({ status: "not_committed", reason: "store_view" });
    expect(await harvestOnly(root, location)).toMatchObject({ status: "stored", proposals: 2 });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
  });

  it("applies a layout effect in the view once: later turns find it current and add no proposal", async () => {
    const root = await moved();
    const storage = await openProjectStorage(root);
    let applied = 0;
    // One lifecycle turn: the layout plan is current once the guide sits at its new path, as the
    // view's base holds it after harvest; otherwise the move applies through the effect guard.
    const layoutTurn = () =>
      runConvergenceInKnowledgeStoreView(
        storage,
        async (viewStorage) => {
          const view = viewStorage.paths.repositoryRoot;
          if (!(await exists(join(view, "docs/guide.md")))) return { state: "idle" } as never;
          const paths = ["docs/guide.md", LAYOUT_MOVED];
          expect(await knowledgeEffectPreflight(view, paths)).toBeNull();
          await applyCommittedKnowledgeEffect({
            repositoryRoot: view,
            writes: GUIDE_MOVE,
            generated: true,
            notice: {
              effect: "repository_layout",
              planId: "klayout_view",
              reason: "moved 1 document",
              crossCheck: "not required",
            },
            apply: async () => {
              applied += 1;
              await mkdir(join(view, "docs/guides"), { recursive: true });
              await rename(join(view, "docs/guide.md"), join(view, LAYOUT_MOVED));
            },
          });
          return { state: "idle" } as never;
        },
        now,
      );
    try {
      expect((await layoutTurn())?.harvest).toMatchObject({ status: "stored", proposals: 2 });
      const first = (await proposals(root)).map((proposal) => proposal.itemId).sort();
      expect(first).toHaveLength(2);
      // The view moved to the store's base, which applies the pending proposals: the layout is
      // current there, so neither of the next two turns applies it again or adds a proposal.
      expect((await layoutTurn())?.harvest).toEqual({ status: "unchanged" });
      expect((await layoutTurn())?.harvest).toEqual({ status: "unchanged" });
      expect(applied).toBe(1);
      expect((await proposals(root)).map((proposal) => proposal.itemId).sort()).toEqual(first);
      expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
    } finally {
      await storage.close();
    }
  });

  it("replaces this checkout's proposal when a commit moves the document's base", async () => {
    const root = await moved();
    let location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nProposed.\n");
    await write(location.viewRoot, "docs/untracked-result.md", "# Left over\n");
    await harvestOnly(root, location);
    const committed = "# Guide\n\nCommitted by a person.\n";
    await writeFile(join(root, "docs/guide.md"), committed);
    git(root, "commit", "--quiet", "-am", "docs: edit the guide");
    location = await sync(root);
    // The base moved: the view holds the new commit, and a result the store holds is back as base.
    expect(await readFile(join(location.viewRoot, "docs/guide.md"), "utf8")).toBe(committed);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nProposed again.\n");
    await harvestOnly(root, location);
    expect((await proposals(root)).filter((proposal) => proposal.path === "docs/guide.md")).toEqual(
      [
        expect.objectContaining({
          baseHash: sha256(committed),
          text: "# Guide\n\nProposed again.\n",
        }),
      ],
    );
  });

  it("holds the harvest on a checkout whose event writer is below schema 21", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nChanged.\n");
    expect(
      await withStore(root, (store) =>
        harvestKnowledgeStoreView({
          location,
          storage: { ...store, writableEventSchemaVersion: 20 },
          now,
        }),
      ),
    ).toEqual({ status: "held", reason: "knowledge_writer_upgrade_pending" });
  });

  it("names private records kept aside in the view, by their absolute paths", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    const at = Date.now() - 1_000;
    const file = `freshness-cycle.json.json.${at}`;
    await write(viewRoot, `.lervo/state/knowledge/set-aside/${file}`, "{broken");
    await write(root, `.lervo/state/knowledge/set-aside/growth.json.size.${at - 1}`, "x");
    expect(await inspectSetAsidePrivateRecords(root, new Date())).toEqual([
      expect.objectContaining({ path: ".lervo/state/knowledge/growth.json", reason: "size" }),
      {
        path: join(viewRoot, ".lervo/state/knowledge/freshness-cycle.json"),
        keptAt: join(viewRoot, ".lervo/state/knowledge/set-aside", file),
        reason: "json",
        at: new Date(at).toISOString(),
      },
    ]);
  });

  it("keeps freshness and convergence changes to one document, in either order", async () => {
    const root = await moved();
    const viewPath = (location: { viewRoot: string }) => join(location.viewRoot, "docs/guide.md");
    // Freshness applies in the view as it does under repository authority; its record names the
    // bytes it applied, which tells harvest the change is freshness's.
    const freshnessApplies = async (location: { viewRoot: string }, text: string) => {
      await writeFile(viewPath(location), text);
      await writeFreshnessCandidate(location.viewRoot, {
        schemaVersion: 1,
        hunks: [],
        candidateId: `kfresh_${sha256(text).slice(7, 31)}`,
        documentPath: "docs/guide.md",
        appliedHash: sha256(text),
        state: "applied",
        updatedAt: now().toISOString(),
      } as unknown as DocumentFreshnessCandidateV1);
    };
    // Convergence first, then freshness on what the view now holds.
    let location = await sync(root);
    await writeFile(viewPath(location), "# Guide\n\nNew first line.\n\nOld second line.\n");
    await harvestOnly(root, location);
    location = await sync(root);
    expect(await readFile(viewPath(location), "utf8")).toBe(
      "# Guide\n\nNew first line.\n\nOld second line.\n",
    );
    await freshnessApplies(location, "# Guide\n\nNew first line.\n\nFresh second line.\n");
    // Another candidate that does not read is kept aside; the change is still freshness's.
    const broken = `.lervo/state/knowledge/freshness-candidates/ff/kfresh_${"f".repeat(24)}.json`;
    await write(location.viewRoot, broken, "{broken");
    await harvestOnly(root, location);
    expect(await inspectSetAsidePrivateRecords(root, new Date())).toEqual([
      expect.objectContaining({ path: join(location.viewRoot, broken), reason: "json" }),
    ]);
    expect(await proposals(root)).toEqual([
      expect.objectContaining({
        baseHash: sha256(GUIDE),
        kinds: ["canonicalization", "freshness"],
        text: "# Guide\n\nNew first line.\n\nFresh second line.\n",
      }),
    ]);
    // Then convergence again, on top of freshness's change.
    location = await sync(root);
    await writeFile(viewPath(location), "# Guide v2\n\nNew first line.\n\nFresh second line.\n");
    await harvestOnly(root, location);
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide v2\n\nNew first line.\n\nFresh second line.\n" }),
    ]);
  });

  it("leaves a group another writer changed since it was read, and derives it again on top", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nMine.\n");
    const plan = await withStore(root, (store) =>
      planKnowledgeStoreViewHarvest({ location, storage: store, now }),
    );
    // Another checkout on the same commit stores its proposal for the same document first.
    await storeProposal(root, "# Guide\n\nTheirs.\n");
    expect(
      await withStore(root, (store) =>
        writeKnowledgeStoreViewHarvest({ storage: store, plan, now }),
      ),
    ).toMatchObject({ status: "stored", raced: 1, proposals: 0 });
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide\n\nTheirs.\n" }),
    ]);
    // The view moves to the other writer's proposal, where convergence derives its change again.
    expect(await readFile(join((await sync(root)).viewRoot, "docs/guide.md"), "utf8")).toBe(
      "# Guide\n\nTheirs.\n",
    );
  });

  it("runs freshness in the view under store authority, and not at all below writer 21", async () => {
    const root = await moved();
    const location = await sync(root);
    const candidate = { candidateId: `kfresh_${"1".repeat(24)}` } as DocumentFreshnessCandidateV1;
    const viewStorage = await openProjectStorage(location.viewRoot);
    const checkout = await openProjectStorage(root);
    try {
      // In the view freshness applies its edit, and harvest proposes it.
      expect(await routeVerifiedFreshness({ storage: viewStorage, now }, candidate)).toBeNull();
      // In the checkout itself it never writes; the candidate waits unchanged.
      expect(await routeVerifiedFreshness({ storage: checkout, now }, candidate)).toBe(candidate);
      const lagging = { ...checkout, writableEventSchemaVersion: 20 } as typeof checkout;
      expect(
        await runDocumentFreshnessCycleByWriteRoute({
          context: { storage: lagging, now } as never,
        }),
      ).toEqual({ status: "yielded" });
    } finally {
      await viewStorage.close();
      await checkout.close();
    }
  });

  it("reads and acknowledges freshness state in the view the stage writes, not the checkout", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    const at = now().toISOString();
    // The view holds the document the stage read, so a diff is drawn from its bytes.
    const viewGuide = "# View guide\n\nOld first line.\n";
    await writeFile(join(viewRoot, "docs/guide.md"), viewGuide);
    const candidate = (
      candidateId: string,
      state: DocumentFreshnessCandidateV1["state"],
    ): DocumentFreshnessCandidateV1 => ({
      schemaVersion: 1,
      candidateId,
      generationId: "kfg_aaaaaaaaaaaaaaaaaaaaaaaa",
      findingDigest: `sha256:${"1".repeat(64)}`,
      bundleHash: `sha256:${"2".repeat(64)}`,
      documentPath: "docs/guide.md",
      sourceHash: sha256(viewGuide),
      priorityClass: "entrypoint",
      operation: "edit",
      hunks: [
        {
          hunkId: "kfh_aaaaaaaaaaaaaaaa",
          range: { startByte: 0, endByte: 12 },
          beforeHash: sha256("# View guide"),
          replacement: "# Guide",
          changeClass: "factual_reference",
          ownership: "user_owned",
          managedBlockId: null,
          authorityRequired: "none",
          crossCheckRequired: false,
          claims: [],
        },
      ],
      archive: null,
      explanation: null,
      reasonsAddressed: ["reference_target_missing"],
      authorityRequired: "none",
      state,
      checks: [],
      crossCheck: "unavailable",
      evidenceCount: 1,
      evidenceTruncated: false,
      beforeBytesRef: null,
      afterHash: `sha256:${"7".repeat(64)}`,
      appliedHash: null,
      appliedHunkIds: [],
      pendingHunkIds: [],
      tokensObserved: 1500,
      rejection: null,
      approval:
        state === "applied"
          ? {
              approvalSource: "lervo_managed",
              approvalRef: `sha256:${"7".repeat(64)}`,
              reviewer: "cross_check run_freshness_eeeeeeeeeeeeeeeeeeeeeeee",
              approvedAt: at,
            }
          : null,
      commitHash: null,
      acknowledgedAt: null,
      detectedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    const inView = `kfresh_${"a".repeat(24)}`;
    const heldInView = `kfresh_${"c".repeat(24)}`;
    await writeFreshnessCandidate(viewRoot, candidate(inView, "applied"));
    await writeFreshnessCandidate(viewRoot, candidate(heldInView, "verified_pending_cross_check"));
    // The checkout's own state froze when the stage moved to the view; nothing reads it now.
    await writeFreshnessCandidate(root, candidate(`kfresh_${"b".repeat(24)}`, "applied"));
    for (const frozen of ["d", "e"])
      await writeFreshnessCandidate(
        root,
        candidate(`kfresh_${frozen.repeat(24)}`, "verified_pending_cross_check"),
      );
    const debt = (documentPath: string) => ({
      findingDigest: `sha256:${"6".repeat(64)}`,
      documentPath,
      candidateId: inView,
      reason: "budget_exceeded" as const,
      since: at,
      attempts: 1,
      retryAt: at,
    });
    const summary = (staleCount: number) => ({ ...emptyFreshnessCycleState().summary, staleCount });
    await writeFreshnessCycleState(viewRoot, {
      ...emptyFreshnessCycleState(),
      summary: summary(2),
      debt: [debt("docs/guide.md")],
    });
    await writeFreshnessCycleState(root, {
      ...emptyFreshnessCycleState(),
      summary: summary(9),
      debt: [debt("docs/frozen.md")],
    });
    const sources = await documentFreshnessAttentionSources(root, now());
    expect(sources.applied.map(({ candidateId }) => candidateId)).toEqual([inView]);
    expect(sources.debt.map(({ documentPath }) => documentPath)).toEqual(["docs/guide.md"]);
    let output = "";
    const io = {
      cwd: root,
      stdout: (text: string) => void (output += text),
      stderr: (text: string) => void (output += text),
    } as never;
    expect(await runKnowledgeFreshness(["status", "--json"], io), output).toBe(0);
    expect(JSON.parse(output)).toMatchObject({
      counts: { byState: { applied: 1, verified_pending_cross_check: 1 } },
      oldestOpen: { candidateId: heldInView },
      summary: { staleCount: 2, awaitingReviewCount: 1 },
    });
    output = "";
    expect(await runKnowledgeFreshness(["review", "--json"], io), output).toBe(0);
    const listed = (JSON.parse(output) as { candidates: { candidateId: string }[] }).candidates;
    expect(listed.map(({ candidateId }) => candidateId)).toEqual([heldInView]);
    output = "";
    expect(await runKnowledgeFreshness(["review", heldInView, "--json"], io), output).toBe(0);
    expect((JSON.parse(output) as { diff: string }).diff).toContain("-# View guide\n+# Guide");
    output = "";
    expect(await runKnowledgeFreshness(["acknowledge", inView], io), output).toBe(0);
    expect((await readFreshnessCandidate(viewRoot, inView))?.acknowledgedAt).not.toBeNull();
    // An apply under store authority is a proposal; undoing it is declining that proposal.
    output = "";
    expect(await runKnowledgeFreshness(["revert", inView], io)).toBe(1);
    expect(output).toContain("lervo knowledge proposal decline");
    // One candidate that does not read fails each list with its code, never a shorter list.
    const broken = `.lervo/state/knowledge/freshness-candidates/ff/kfresh_${"f".repeat(24)}.json`;
    await write(viewRoot, broken, "{broken");
    for (const action of ["status", "review"]) {
      output = "";
      expect(await runKnowledgeFreshness([action], io), action).toBe(1);
      expect(output).toContain(`freshness_state_unreadable: ${broken}`);
    }
    expect(await readDocumentFreshnessAttention(root, now())).toBeNull();
    expect(await readFile(join(viewRoot, broken), "utf8")).toBe("{broken");
  });

  it("reads the main checkout's view from a linked worktree, which runs no stage (pli_7b7f1e99)", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    const linked = resolve(root, "..", `${resolve(root).split("/").pop()}-linked`);
    roots.push(linked);
    git(root, "worktree", "add", "--quiet", "--detach", linked);
    const at = now().toISOString();
    await writeFreshnessCycleState(viewRoot, {
      ...emptyFreshnessCycleState(),
      lastCycleAt: at,
      debt: [
        {
          findingDigest: `sha256:${"6".repeat(64)}`,
          documentPath: "docs/guide.md",
          candidateId: `kfresh_${"a".repeat(24)}`,
          reason: "budget_exceeded",
          since: at,
          attempts: 1,
          retryAt: at,
        },
      ],
    });
    // The linked worktree's own state, which no stage writes, is never read.
    await writeFreshnessCycleState(linked, { ...emptyFreshnessCycleState(), lastCycleAt: at });
    const sources = await documentFreshnessAttentionSources(linked, now());
    expect(sources.debt.map(({ documentPath }) => documentPath)).toEqual(["docs/guide.md"]);
    let output = "";
    const io = (cwd: string) =>
      ({
        cwd,
        stdout: (text: string) => void (output += text),
        stderr: (text: string) => void (output += text),
      }) as never;
    expect(await runKnowledgeFreshness(["status", "--json"], io(linked)), output).toBe(0);
    expect(JSON.parse(output)).toMatchObject({
      lastCycleAt: at,
      debt: [{ documentPath: "docs/guide.md", reason: "budget_exceeded" }],
    });
    output = "";
    expect(await runKnowledgeFreshness(["status"], io(linked)), output).toBe(0);
    expect(output).toContain("Lervo debt 1");
    expect(output).toContain("Lervo debt docs/guide.md · budget_exceeded");
    // A decision from the linked worktree waits on the main checkout's lock, as its stage does.
    output = "";
    const busy = await withDocumentFreshnessOwnerLock(root, () =>
      runKnowledgeFreshness(["acknowledge", `kfresh_${"f".repeat(24)}`], io(linked)),
    );
    expect(busy, output).toBe(1);
    expect(output).toContain("The knowledge worker holds the repository lock");
    // The view, and a workspace inside it, have the repository route and read their own state.
    const workspace = join(viewRoot, ".lervo/state/knowledge/workspaces/w1");
    git(root, "worktree", "add", "--quiet", "--detach", workspace);
    await writeFreshnessCycleState(workspace, emptyFreshnessCycleState());
    await writeFreshnessCycleState(viewRoot, { ...emptyFreshnessCycleState(), lastCycleAt: at });
    for (const [own, debt] of [
      [viewRoot, "Lervo debt 0 (no owner action)"],
      [workspace, "Lervo debt not observed: no cycle ran here"],
    ] as const) {
      output = "";
      expect(await runKnowledgeFreshness(["status"], io(own)), output).toBe(0);
      expect(output).toContain(debt);
    }
  });

  it("keeps freshness's change through the next turns: harvest, freshness, harvest", async () => {
    const root = await moved();
    const storage = await openProjectStorage(root);
    let viewRoot = "";
    const turn = (change?: (view: string) => Promise<void>) =>
      runConvergenceInKnowledgeStoreView(
        storage,
        async (viewStorage) => {
          viewRoot = viewStorage.paths.repositoryRoot;
          await change?.(viewRoot);
          return { state: "idle" } as never;
        },
        now,
      );
    try {
      const canonical = "# Guide\n\nNew first line.\n\nOld second line.\n";
      const fresh = "# Guide\n\nNew first line.\n\nFresh second line.\n";
      expect(
        (await turn((view) => writeFile(join(view, "docs/guide.md"), canonical)))?.harvest,
      ).toMatchObject({ status: "stored", proposals: 1 });
      // Freshness runs after convergence in the same worker cycle, in the view moved to the store.
      expect(await readFile(join(viewRoot, "docs/guide.md"), "utf8")).toBe(canonical);
      await writeFile(join(viewRoot, "docs/guide.md"), fresh);
      // The next turn harvests freshness's change before it moves; the one after changes nothing.
      await turn();
      expect((await turn())?.harvest).toEqual({ status: "unchanged" });
      expect(await proposals(root)).toEqual([expect.objectContaining({ text: fresh })]);
    } finally {
      await storage.close();
    }
  });

  it("never overwrites a proposal another writer changed after the view's base applied it", async () => {
    const root = await moved();
    let location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nMine.\n");
    await harvest(root);
    location = await sync(root);
    // Between turns, another checkout on the same commit replaces the proposal.
    await storeProposal(root, "# Guide\n\nTheirs.\n");
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nMine, again.\n");
    expect(await harvestOnly(root, location)).toMatchObject({ status: "stored", raced: 1 });
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide\n\nTheirs.\n" }),
    ]);
  });

  it("reads the base's proposal hashes again when another writer rewrites one with the same content", async () => {
    const root = await moved();
    let location = await sync(root);
    const text = "# Guide\n\nShared.\n";
    await writeFile(join(location.viewRoot, "docs/guide.md"), text);
    await harvest(root);
    // Another checkout stores the same bytes under its own digest: the item hash changes, the
    // document does not, and the view must still harvest its next change instead of racing.
    await storeProposal(root, text);
    location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nShared, then mine.\n");
    expect(await harvestOnly(root, location)).toMatchObject({
      status: "stored",
      raced: 0,
      proposals: 1,
    });
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide\n\nShared, then mine.\n" }),
    ]);
  });

  it("drops moved files the store does not hold from the base and keeps a file's mode", async () => {
    const root = await moved({ cleanup: false });
    await writeFile(join(root, "tool.sh"), "#!/bin/sh\necho old\n", { mode: 0o755 });
    git(root, "add", "tool.sh");
    git(root, "commit", "--quiet", "-m", "chore: add a tool");
    let location = await sync(root);
    // Before the cleanup merges, the base holds the store's record, not a stale copy.
    expect(await readFile(join(location.viewRoot, RECORD), "utf8")).toBe(record("1"));
    await withStore(root, async (store) => {
      const ledger = readKnowledgeStore(store);
      const itemId = [...(await readKnowledgeItemPaths(store, ledger))].find(
        ([, path]) => path === RECORD,
      )![0];
      await writeKnowledge(store, {
        request: {
          requestId: `kwr_${"8".repeat(24)}`,
          origin: "lervo",
          baseVersion: ledger.version,
          afterRequestIds: [],
          changes: [{ itemId, kind: "normalization_result", contentHash: null }],
        },
        contents: new Map(),
        writer: "local",
      });
    });
    await writeFile(join(location.viewRoot, "tool.sh"), "#!/bin/sh\necho new\n");
    await harvestOnly(root, location);
    location = await sync(root);
    expect(await exists(join(location.viewRoot, RECORD))).toBe(false);
    expect(git(location.viewRoot, "ls-files", "-s", "tool.sh")).toMatch(/^100755 /u);
  });

  it("reads a suite the checkout never committed from the checkout, not from the view's tree", async () => {
    const root = await moved();
    const project = await openProjectStorage(root);
    try {
      expect(await ensureDefaultKnowledgeSuite({ storage: project, now: now() })).toBe(true);
    } finally {
      await project.close();
    }
    const suitePath = resolve(root, DEFAULT_KNOWLEDGE_SUITE_PATH);
    const ownerSuite = (await readFile(suitePath, "utf8")).replace(
      DEFAULT_KNOWLEDGE_SUITE_ID,
      "project.checks",
    );
    await write(root, ".lervo/verifications/project.checks.yaml", ownerSuite);
    const { viewRoot } = await sync(root);
    // A canonical worker's workspace lies under the view's own state.
    const workspace = resolve(viewRoot, ".lervo/state/workspaces/worker");
    await mkdir(workspace, { recursive: true });
    for (const runRoot of [viewRoot, workspace])
      for (const suiteId of [DEFAULT_KNOWLEDGE_SUITE_ID, "project.checks"])
        expect((await loadConvergenceSuite(runRoot, suiteId)).suiteId).toBe(suiteId);

    // Lervo's own suite goes back where it was installed, and the view stays as the base left it.
    await rm(suitePath);
    expect((await loadConvergenceSuite(viewRoot, DEFAULT_KNOWLEDGE_SUITE_ID)).suiteId).toBe(
      DEFAULT_KNOWLEDGE_SUITE_ID,
    );
    expect(await exists(suitePath)).toBe(true);
    expect(await exists(resolve(viewRoot, ".lervo/verifications"))).toBe(false);
    expect(git(viewRoot, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  const guideIn = (location: { viewRoot: string }) =>
    readFile(join(location.viewRoot, "docs/guide.md"), "utf8");
  /** Commits the guide as `text` on the checked-out branch, as the owner would. */
  async function commitGuide(root: string, text: string): Promise<void> {
    await write(root, "docs/guide.md", text);
    git(root, "commit", "--quiet", "-am", "docs: edit the guide");
  }

  it("follows the owner's own commits on the base branch", async () => {
    const root = await moved();
    await commitGuide(root, "# Guide\n\nThe owner's unpushed line.\n");
    expect(await guideIn(await sync(root))).toContain("unpushed line");
  });

  it("reads the base branch, never the feature branch the checkout is on (ADR-0610)", async () => {
    const root = await moved();
    git(root, "push", "--quiet", "origin", "main");
    git(root, "checkout", "--quiet", "-b", "feature");
    await commitGuide(root, "# Guide\n\nUnfinished feature text.\n");
    const head = git(root, "rev-parse", "HEAD");
    const first = await sync(root);
    expect(await guideIn(first)).toBe(GUIDE);
    // A commit on the feature branch rebuilds nothing; a base that moved does.
    const built = git(first.viewRoot, "rev-parse", "HEAD");
    git(root, "commit", "--quiet", "--allow-empty", "-m", "wip");
    expect(git((await sync(root)).viewRoot, "rev-parse", "HEAD")).toBe(built);
    git(root, "reset", "--quiet", "--hard", head.trim());
    const merged = git(root, "rev-parse", "HEAD").trim();
    git(root, "update-ref", "refs/remotes/origin/main", merged);
    expect(await guideIn(await sync(root))).toContain("Unfinished feature text");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it.each([
    [
      "names no branch",
      (root: string) => git(root, "update-ref", "-d", "refs/remotes/origin/main"),
    ],
    ["does not exist", (root: string) => git(root, "remote", "remove", "origin")],
  ])("reads the local base branch off it when origin %s", async (_state, change) => {
    const root = await moved();
    change(root);
    git(root, "checkout", "--quiet", "--detach");
    await commitGuide(root, "# Guide\n\nDetached text.\n");
    expect(await guideIn(await sync(root))).toBe(GUIDE);
  });

  it.each([
    ["on a feature branch", ["checkout", "--quiet", "-b", "feature"]],
    ["on a base branch with the owner's own commits", null],
  ] as const)(
    "keeps maintaining a checkout %s and writes nothing there",
    async (_state, branch) => {
      const root = await moved({ scannable: true });
      if (branch === null) await commitGuide(root, "# Guide\n\nThe owner's unpushed line.\n");
      else git(root, ...branch);
      const before = [git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain")];
      const storage = await openProjectStorage(root);
      try {
        const cycle = await runAutonomousKnowledgeWorker({
          storage,
          workerId: "beside-the-owner",
          provider: "claude",
          executable: join(root, "no-provider"),
          admissionDirectory: join(roots[0]!, "admission"),
          liveWorkPending: async () => false,
        });
        expect(cycle).toMatchObject({ status: "processed" });
      } finally {
        await storage.close();
      }
      // Convergence reached the view.
      const location = knowledgeStoreViewLocation(await realpath(root));
      expect(await guideIn(location)).toBe(
        branch === null ? "# Guide\n\nThe owner's unpushed line.\n" : GUIDE,
      );
      expect([git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain")]).toEqual(before);
    },
  );

  it("runs convergence in the view under store authority and retires the view after a restore", async () => {
    const root = await moved();
    const storage = await openProjectStorage(root);
    let ranIn: string | null = null;
    try {
      await runConvergenceByWriteRoute(storage, async (runStorage) => {
        ranIn = runStorage.paths.repositoryRoot;
        return { state: "idle" } as never;
      });
    } finally {
      await storage.close();
    }
    const location = (await knowledgeStoreViewOf(ranIn!))!;
    expect(location.viewRoot).toBe(ranIn);
    expect(await retireKnowledgeStoreView(root)).toBe(true);
    expect(await exists(location.viewRoot)).toBe(false);
    expect(await exists(location.registrationPath)).toBe(false);
    // Repository authority starts the integration ref again from the checkout's HEAD.
    expect(() => git(root, "rev-parse", "--verify", "--quiet", INTEGRATION_REF)).toThrow();
  });
});
