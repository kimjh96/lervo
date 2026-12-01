import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { sha256, type DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readKnowledgeContent,
  readKnowledgeOwnerWriteRoute,
  readKnowledgeStore,
  readKnowledgeStoreViewSkips,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runConvergenceByWriteRoute } from "../../../packages/repository-knowledge-runtime/src/convergence-write-route.js";
import { routeVerifiedFreshness } from "../../../packages/repository-knowledge-runtime/src/freshness-store-proposal.js";
import {
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposals,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import { lintKnowledgeAuthorityAgreement } from "../../../packages/repository-knowledge-runtime/src/knowledge-authority-agreement.js";
import { readKnowledgeItemPaths } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-item-paths.js";
import { retireKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-convergence.js";
import {
  harvestKnowledgeStoreView,
  planKnowledgeStoreViewHarvest,
  writeKnowledgeStoreViewHarvest,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-harvest.js";
import { writeFreshnessCandidate } from "../../../packages/repository-knowledge-runtime/src/freshness-state-store.js";
import { runDocumentFreshnessCycleByWriteRoute } from "../../../packages/repository-knowledge-runtime/src/freshness-write-route.js";
import { knowledgeStoreViewOf } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-location.js";
import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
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
const now = () => new Date("2026-12-02T09:00:00.000Z");

/** A repository whose knowledge moved to the store, with its cleanup merged into the checkout. */
async function moved(): Promise<string> {
  const root = await storeRepository(roots, { "docs/guide.md": GUIDE, [RECORD]: record("1") });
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
    expect(git(root, "rev-parse", "--verify", location.integrationRef).trim()).toBe(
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
      expect(await readKnowledgeOwnerWriteRoute(path)).toEqual({ route: "repository" });
    }
    expect(await readKnowledgeOwnerWriteRoute(root)).toEqual({ route: "store" });
    expect(await lintKnowledgeAuthorityAgreement(location.viewRoot)).toEqual([]);
    // The base's own changes, such as the policy, are never harvested.
    expect(await harvestOnly(root, location)).toEqual({ status: "unchanged" });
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

  it("leaves rule and Lervo-managed files to attention, once per path and content", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, rulePath), "# Rewritten rule\n");
    await writeFile(join(location.viewRoot, ".lervo/knowledge/document-layout.yaml"), "x: 1\n");
    expect(await harvestOnly(root, location)).toMatchObject({ status: "stored", skipped: 2 });
    const first = await readKnowledgeStoreViewSkips(location);
    expect(first?.skipped.map((skip) => [skip.path, skip.reason])).toEqual([
      [".lervo/knowledge/document-layout.yaml", "knowledge_store_view_stays_effect"],
      [rulePath, "knowledge_store_view_rule_effect"],
    ]);
    await harvestOnly(root, location);
    expect((await readKnowledgeStoreViewSkips(location))?.skipped).toEqual(first?.skipped);
    expect((await readKnowledgeStoreViewAttention(root)).map((issue) => issue.code)).toEqual([
      "knowledge_store_view_stays_effect",
      "knowledge_store_view_rule_effect",
    ]);
    expect(await proposals(root)).toEqual([]);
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
    await harvestOnly(root, location);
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
    await withStore(root, async (store) => {
      const theirs = new TextEncoder().encode("# Guide\n\nTheirs.\n");
      await store.artifacts.put(theirs);
      await store.artifacts.put(new TextEncoder().encode(GUIDE));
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
          requestId: `kwr_${"9".repeat(24)}`,
          origin: "lervo",
          baseVersion: readKnowledgeStore(store).version,
          afterRequestIds: [],
          changes: [
            {
              itemId: documentProposalItemId("docs/guide.md", sha256(GUIDE)),
              kind: "document_proposal",
              contentHash: sha256(encoded),
            },
          ],
        },
        contents: new Map([[sha256(encoded), encoded]]),
        writer: "local",
      });
    });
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
      // In the view the route is `repository`: freshness applies there, and harvest proposes it.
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
    expect(() => git(root, "rev-parse", "--verify", "--quiet", location.integrationRef)).toThrow();
  });
});
