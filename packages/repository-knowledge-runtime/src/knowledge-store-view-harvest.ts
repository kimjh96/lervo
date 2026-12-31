// Harvest: the only writer of convergence and freshness results to the store (knowledge-store.md
// "Convergence under store authority"). What changed in the view, verified there through each
// writer's own checks before it settled, becomes store items, their paths, and document proposals,
// in versions of at most 200 changes that never split an atomic effect. Nothing is written to the
// checkout. A skipped path is recorded for attention, once per path and content.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writerEventSchemaVersion } from "@lervo/event-contract";
import { loadDocumentRegistry } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  assertNoKnowledgeMaterializationTransaction,
  canonicalJson,
  planInstructionBridgeRebindings,
  sha256,
} from "@lervo/repository-knowledge";

import { listFreshnessCandidates } from "./freshness-state-store.js";
import {
  checkoutDigest,
  documentProposalDeclined,
  documentProposalItemId,
  readDocumentProposals,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeAliases } from "./knowledge-store-migration-aliases.js";
import { readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import {
  knowledgeStoreViewGroups,
  type KnowledgeStoreViewSkipReason,
} from "./knowledge-store-view-classify.js";
import { viewChangedPaths } from "./knowledge-store-view-files.js";
import { committedFiles } from "./knowledge-store-view-git.js";
import { emptyPlan, planHarvestGroup, type Planned } from "./knowledge-store-view-harvest-plan.js";
import {
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
} from "./knowledge-store-view-location.js";
import { recordKnowledgeStoreViewSkips } from "./knowledge-store-view-skips.js";

/** The schema `knowledge_path` items and `canonicalization` proposals take. */
export const KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA = 21;
const MAXIMUM_CHANGES_PER_VERSION = 200;

export type KnowledgeStoreViewHarvest =
  | { status: "unchanged" | "busy" }
  | { status: "held"; reason: "knowledge_writer_upgrade_pending" | "base_superseded" }
  | {
      status: "stored";
      versions: number;
      items: number;
      proposals: number;
      skipped: number;
      /** Groups another writer changed since planning read them; they are derived again. */
      raced: number;
    };

/** What harvest would write, before it writes; `plans` is empty when nothing changed. */
export interface KnowledgeStoreViewHarvestPlan {
  status: "planned" | "unchanged" | "busy" | "held";
  plans: Planned[];
  checkout: string;
  skipped: number;
}

async function viewBytes(
  viewRoot: string,
  path: string,
): Promise<Uint8Array | null | "unsupported"> {
  const stats = await lstat(join(viewRoot, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stats === null) return null;
  return stats.isFile() ? readFile(join(viewRoot, path)) : "unsupported";
}

/** The bytes each freshness candidate in the view last applied, by document path; one that does not read is kept aside. */
async function freshnessApplied(viewRoot: string): Promise<Map<string, string>> {
  const applied = new Map<string, string>();
  for (const candidate of await listFreshnessCandidates(viewRoot, "set_aside"))
    if (candidate.appliedHash !== null) applied.set(candidate.documentPath, candidate.appliedHash);
  return applied;
}

function batches(plans: readonly Planned[]): Planned[] {
  const out: Planned[] = [];
  for (const plan of plans) {
    const last = out.at(-1);
    if (
      last === undefined ||
      last.changes.length + plan.changes.length > MAXIMUM_CHANGES_PER_VERSION
    )
      out.push(emptyPlan());
    const target = out.at(-1)!;
    target.changes.push(...plan.changes);
    for (const [hash, bytes] of plan.contents) target.contents.set(hash, bytes);
    target.events.push(...plan.events);
    target.items += plan.items;
    target.proposals += plan.proposals;
  }
  return out.filter((plan) => plan.changes.length > 0);
}

/**
 * Adds to `changed` each bridge record bound to the entrypoints this harvest proposes (ADR-0912).
 * Freshness and other writers change an entrypoint alone, and either proposal applied without the
 * other leaves a stale binding. A declined entrypoint is not proposed, so its record binds the
 * committed bytes.
 */
async function joinReboundRecords(input: {
  viewRoot: string;
  storage: KnowledgeStoreStorage;
  changed: Map<string, Uint8Array | null>;
  committed: ReadonlyMap<string, Uint8Array>;
}): Promise<void> {
  const written = new Map<string, string>();
  for (const [path, bytes] of input.changed) {
    if (bytes === null) continue;
    const base = input.committed.get(path);
    const baseHash = base === undefined ? null : sha256(base);
    const contentHash = sha256(bytes);
    const itemId = documentProposalItemId(path, baseHash);
    if (!documentProposalDeclined(input.storage, itemId, contentHash))
      written.set(path, contentHash);
    else if (baseHash !== null) written.set(path, baseHash);
  }
  for (const record of await planInstructionBridgeRebindings(input.viewRoot, written))
    input.changed.set(record.path, new TextEncoder().encode(record.content));
}

/**
 * Reads what convergence changed in the view since its base, and the bridge records the base itself
 * rebound, and plans the store changes.
 */
export async function planKnowledgeStoreViewHarvest(input: {
  location: KnowledgeStoreViewLocation;
  storage: KnowledgeStoreStorage;
  now: () => Date;
}): Promise<KnowledgeStoreViewHarvestPlan> {
  const { location, storage } = input;
  const checkout = checkoutDigest(location.checkoutRoot);
  const none = (status: KnowledgeStoreViewHarvestPlan["status"]) => ({
    status,
    plans: [],
    checkout,
    skipped: 0,
  });
  const registration = await readKnowledgeStoreViewRegistration(location);
  if (registration?.baseCommit == null) return none("unchanged");
  try {
    // An effect still in flight is neither verified nor settled; it is harvested next turn.
    await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: location.viewRoot });
  } catch {
    return none("busy");
  }
  const paths = new Set([
    ...(await viewChangedPaths(location.viewRoot, registration.baseCommit)),
    ...registration.reboundRecords,
  ]);
  if (paths.size === 0) return none("unchanged");
  if (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) <
    KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA
  )
    return none("held");
  const changed = new Map<string, Uint8Array | null>();
  const skipped: {
    path: string;
    contentHash: string | null;
    reason: KnowledgeStoreViewSkipReason;
  }[] = [];
  for (const path of paths) {
    const bytes = await viewBytes(location.viewRoot, path);
    if (bytes === "unsupported")
      skipped.push({ path, contentHash: null, reason: "knowledge_store_view_path_unsupported" });
    else changed.set(path, bytes);
  }
  // A proposal's base is the checkout's committed bytes the view's base was built on.
  const committed = (names: Iterable<string>) =>
    committedFiles(location.checkoutRoot, `${registration.baseCommit}^`, [...names]);
  await joinReboundRecords({
    viewRoot: location.viewRoot,
    storage,
    changed,
    committed: await committed(changed.keys()),
  });
  const ledger = readKnowledgeStore(storage);
  const existing = new Map(
    (await readDocumentProposals(storage, ledger)).map((proposal) => [proposal.itemId, proposal]),
  );
  const registry = await loadDocumentRegistry(location.checkoutRoot).catch(() => null);
  const context = {
    changed,
    committed: await committed(changed.keys()),
    ownership: new Map(
      Object.values(registry?.documents ?? {}).map((record) => [
        record.path,
        record.ownership.mode,
      ]),
    ),
    aliases: await readKnowledgeAliases(storage),
    existing,
    baseProposals: new Map(Object.entries(registration.baseProposals)),
    superseded: (path: string, baseHash: string | null) =>
      [...existing.values()].filter(
        (proposal) =>
          proposal.path === path &&
          proposal.checkoutDigest === checkout &&
          proposal.baseHash !== baseHash,
      ),
    stored: (itemId: string) => ledger.items.has(itemId),
    freshnessApplied: await freshnessApplied(location.viewRoot),
    storage,
    checkout,
  };
  const plans: Planned[] = [];
  for (const group of knowledgeStoreViewGroups(changed)) {
    const planned = await planHarvestGroup({ ...context, group });
    if ("plan" in planned) plans.push(planned.plan);
    else
      for (const path of group)
        skipped.push({
          path,
          contentHash: changed.get(path) == null ? null : sha256(changed.get(path)!),
          reason: path === planned.at ? planned.skip : "knowledge_store_view_group_skipped",
        });
  }
  await recordKnowledgeStoreViewSkips(location, skipped, input.now());
  return { status: "planned", plans, checkout, skipped: skipped.length };
}

/**
 * Writes a planned harvest. A group whose proposal items another writer changed since the view's
 * base applied them is not written: rebuildable items take the last write received, so writing it
 * would drop the other change. The view then moves to the new base and convergence derives it again.
 */
export async function writeKnowledgeStoreViewHarvest(input: {
  storage: KnowledgeStoreStorage;
  plan: KnowledgeStoreViewHarvestPlan;
  now: () => Date;
}): Promise<KnowledgeStoreViewHarvest> {
  const { storage, plan } = input;
  if (plan.status === "held") return { status: "held", reason: "knowledge_writer_upgrade_pending" };
  if (plan.status !== "planned") return { status: plan.status };
  const current = readKnowledgeStore(storage);
  const fresh = plan.plans.filter((group) =>
    [...group.expected].every(
      ([itemId, hash]) => (current.items.get(itemId)?.contentHash ?? null) === hash,
    ),
  );
  let versions = 0;
  for (const batch of batches(fresh)) {
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(canonicalJson({ view: plan.checkout, changes: batch.changes })).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: batch.changes,
      },
      contents: batch.contents,
      writer: "local",
      now: input.now(),
      withVersion: () => batch.events,
    });
    if (decision.outcome === "rejected") {
      if (decision.failureCode === "base_superseded")
        return { status: "held", reason: "base_superseded" };
      throw new Error(`The convergence harvest was refused (${decision.failureCode}).`);
    }
    versions += 1;
  }
  return {
    status: "stored",
    versions,
    items: fresh.reduce((sum, group) => sum + group.items, 0),
    proposals: fresh.reduce((sum, group) => sum + group.proposals, 0),
    skipped: plan.skipped,
    raced: plan.plans.length - fresh.length,
  };
}

/** Carries the view's verified changes since its base into the store. */
export async function harvestKnowledgeStoreView(input: {
  location: KnowledgeStoreViewLocation;
  storage: KnowledgeStoreStorage;
  now: () => Date;
}): Promise<KnowledgeStoreViewHarvest> {
  const plan = await planKnowledgeStoreViewHarvest(input);
  return writeKnowledgeStoreViewHarvest({ storage: input.storage, plan, now: input.now });
}
