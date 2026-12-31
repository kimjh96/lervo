// Checkouts whose knowledge store holds document proposals, and the agent sessions they are offered
// to. A test file that uses it removes `roots` after each test.
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { canonicalJson, knowledgeProposalItemId, sha256 } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { FakeForge, storeRepository } from "./knowledge-store-fixture.js";

export const roots: string[] = [];

/** The store item, the event ID, and the stored bytes of one normalization proposal. */
export function normalizationProposal(
  root: string,
  document: { path: string; baseHash: string | null; proposed: string },
): { itemId: string; eventId: string; bytes: Uint8Array } {
  const itemId = knowledgeProposalItemId(
    `document:${document.path}\0${document.baseHash ?? "absent"}`,
  );
  return {
    itemId,
    eventId: itemId.replace(/^proposal_/u, "kpr_"),
    bytes: Buffer.from(
      `${canonicalJson({
        schemaVersion: 1,
        path: document.path,
        baseHash: document.baseHash,
        contentHash: sha256(Buffer.from(document.proposed)),
        checkoutDigest: sha256(root),
        kinds: ["normalization"],
      })}\n`,
    ),
  };
}

export const GUIDE = "# Guide\n\nFirst line.\n\nSecond line.\n";
export const PROPOSED = "# Guide\n\nFirst line, normalized.\n\nSecond line.\n";
export const STAGED = "# Guide\n\nFirst line.\n\nSecond line, edited by the agent.\n";
export const SESSION = "session-proposal";
export const AGENT = `agt_${"d".repeat(24)}`;
export const at = new Date("2026-12-02T09:00:00.000Z");
export const DAY_MS = 86_400_000;

export async function withStore<T>(
  root: string,
  use: (storage: KnowledgeStoreStorage) => Promise<T>,
) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/** Records that `sessionId` was launched for `agentId`, so the gate offers it proposals. */
export async function launchAgent(sessionId: string, agentId: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId,
    provider: "claude",
    projectId: "prj_store_fixture",
    branch: "main",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: at.toISOString(),
    agentId,
  });
}

/** Moves the checkout's knowledge to its store; the cleanup branch stays unmerged. */
export async function planAndApplyMigration(root: string): Promise<void> {
  await withStore(root, async (storage) => {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
  });
}

/**
 * A checkout at store authority with one pending normalization proposal for each of `paths`, each
 * a document holding GUIDE; `proposalId` names the first. `storedAt` says when each was stored,
 * and `move` how the knowledge got to the store: a background cycle needs `moveKnowledgeToStore`.
 */
export async function checkoutWithProposal(
  proposed = PROPOSED,
  paths: readonly string[] = ["docs/guide.md"],
  {
    storedAt = () => at,
    move = planAndApplyMigration,
  }: {
    storedAt?: (path: string) => Date;
    move?: (root: string) => Promise<void>;
  } = {},
): Promise<{ root: string; proposalId: string; proposalIds: string[] }> {
  const root = await storeRepository(roots, Object.fromEntries(paths.map((path) => [path, GUIDE])));
  await move(root);
  const proposalIds = await withStore(root, async (storage) => {
    await storage.artifacts.put(Buffer.from(GUIDE));
    const eventIds: string[] = [];
    for (const path of paths) {
      const target = { path, storedAt: storedAt(path) };
      eventIds.push((await storeProposalContent(storage, root, proposed, target)).eventId);
    }
    return eventIds;
  });
  await launchAgent(SESSION, AGENT);
  return { root, proposalId: proposalIds[0]!, proposalIds };
}

export async function proposalEvents(root: string) {
  return withStore(root, async (storage) =>
    storage.events
      .list({ types: ["knowledge.proposal.recorded"], limit: 100 })
      .map((event) => event.payload as Record<string, unknown>)
      .filter((payload) => payload.state !== "stored"),
  );
}

/** Stores `proposed` as the proposal for a document over GUIDE, as harvest does. */
export async function storeProposalContent(
  storage: KnowledgeStoreStorage,
  root: string,
  proposed: string,
  { path, storedAt }: { path: string; storedAt: Date } = { path: "docs/guide.md", storedAt: at },
): Promise<{ itemId: string; eventId: string; contentHash: string }> {
  await storage.artifacts.put(Buffer.from(proposed));
  const baseHash = sha256(Buffer.from(GUIDE));
  const { itemId, eventId, bytes } = normalizationProposal(root, { path, baseHash, proposed });
  const contentHash = sha256(bytes);
  const baseVersion = readKnowledgeStore(storage).version;
  await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(`${baseVersion}\0${contentHash}`).slice(7, 31)}`,
      origin: "lervo",
      baseVersion,
      afterRequestIds: [],
      changes: [{ itemId, kind: "document_proposal", contentHash }],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
    now: storedAt,
  });
  return { itemId, eventId, contentHash };
}
