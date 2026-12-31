// A repository whose knowledge moved to the store, and the view its upkeep works in.
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  applyDurableKnowledgeOperations,
  canonicalJson,
  knowledgeMaterializationTransactionRoot,
  sha256,
} from "@lervo/repository-knowledge";
import { expect } from "vitest";

import { convergenceDelegationPlanHash } from "../src/delegation-contract.js";
import {
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposals,
} from "../src/knowledge-store-document-proposal.js";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
} from "../src/knowledge-store-migration.js";
import { harvestKnowledgeStoreView } from "../src/knowledge-store-view-harvest.js";
import { syncKnowledgeStoreView } from "../src/knowledge-store-view-sync.js";
import {
  readKnowledgeContent,
  readKnowledgeStore,
  writeKnowledge,
} from "../src/knowledge-store.js";
import { storeRepository, withStore } from "./knowledge-store-checkout-fixture.js";
import { FakeForge, git, write } from "./knowledge-store-migration-fixture.js";

export const RECORD =
  ".lervo/knowledge/document-normalizations/ab/knormdoc_ab0000000000000000000000.yaml";
export const record = (version: string) =>
  `schemaVersion: 1\nsourcePath: docs/guide.md\noutputs:\n  - path: docs/guide.md\nversion: ${version}\n`;
export const GUIDE = "# Guide\n\nOld first line.\n\nOld second line.\n";
export const LAYOUT = ".lervo/knowledge/document-layout.yaml";
export const LAYOUT_MOVED = "docs/guides/guide.md";
export const GUIDE_MOVE = new Map([
  ["docs/guide.md", null],
  [LAYOUT_MOVED, sha256(GUIDE)],
]);
export const BRIDGE = ".lervo/knowledge/instruction-bridges/claude.json";
const HALF_WRITTEN = record("half written");
export const now = () => new Date("2026-12-02T09:00:00.000Z");

export const INTEGRATION_REF = "refs/heads/lervo/knowledge-integration";

/** A reviewed convergence delegation, as the parent agent bound it. */
export function delegation(expiresAt = "2099-01-01T00:00:00.000Z"): string {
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
    expiresAt,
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
export async function moved(
  options: { cleanup?: boolean; scannable?: boolean } = {},
): Promise<string> {
  const root = await storeRepository({ "docs/guide.md": GUIDE, [RECORD]: record("1") });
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

export const sync = (root: string) =>
  withStore(root, (store) => syncKnowledgeStoreView(root, store));
export const harvest = (root: string) =>
  withStore(root, async (store) =>
    harvestKnowledgeStoreView({ location: await sync(root), storage: store, now }),
  );
export const harvestOnly = (root: string, location: Awaited<ReturnType<typeof sync>>) =>
  withStore(root, (store) => harvestKnowledgeStoreView({ location, storage: store, now }));
export const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

export async function proposals(root: string) {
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

/** What the events say of the proposals that ended without a commit or a session (ADR-1181). */
export const proposalEnds = (root: string) =>
  withStore(root, async (store) =>
    store.events
      .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
      .filter(({ payload }) => (payload as { state?: string }).state === "ended")
      .map(({ schemaVersion, payload }) => ({ ...(payload as object), schemaVersion })),
  );

/** Another checkout's proposal for the guide on the same commit, written straight to the store. */
export async function storeProposal(root: string, text: string): Promise<void> {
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

export const guideIn = (location: { viewRoot: string }) =>
  readFile(join(location.viewRoot, "docs/guide.md"), "utf8");

/** Commits the guide as `text` on the checked-out branch, as the owner would. */
export async function commitGuide(root: string, text: string): Promise<void> {
  await write(root, "docs/guide.md", text);
  git(root, "commit", "--quiet", "-am", "docs: edit the guide");
}

/** Stops a write in the view after its first file is in place, as a killed process does. */
export async function stopAWrite(
  viewRoot: string,
  before: string | null = record("1"),
): Promise<void> {
  await expect(
    applyDurableKnowledgeOperations({
      repositoryRoot: viewRoot,
      projectId: "prj_store_fixture",
      planId: `kstruct_${"0".repeat(24)}`,
      operations: [
        {
          path: RECORD,
          ownership: "user",
          action: before === null ? "create" : "update",
          mediaType: "application/yaml",
          ...(before === null ? {} : { expectedCurrentHash: sha256(before) }),
          content: HALF_WRITTEN,
          desiredHash: sha256(HALF_WRITTEN),
        },
      ],
      receipt: {},
      recordApplied: () => undefined,
      failureInjector: (phase) => (phase === "published:0" ? "interrupt" : undefined),
    }),
  ).rejects.toThrow();
  expect(await readFile(join(viewRoot, RECORD), "utf8")).toBe(HALF_WRITTEN);
}

/** Leaves the record of a write stopped by `stopAWrite` unreadable, so nothing can settle it. */
export async function breakWriteRecord(viewRoot: string): Promise<void> {
  const place = knowledgeMaterializationTransactionRoot(viewRoot);
  const records = (await readdir(place)).filter((name) => name.endsWith(".json"));
  expect(records).toHaveLength(1);
  await writeFile(join(place, records[0]!), "{broken");
}
