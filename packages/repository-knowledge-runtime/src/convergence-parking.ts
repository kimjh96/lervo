import { inOneOrder } from "@lervo/name-order-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  replayKnowledgeConvergence,
  sha256,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
  type KnowledgeConvergenceReplay,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";

import { waitingConvergenceStage } from "./stage-receipt.js";
import { resolveIntegrationTarget } from "./integration-target-sync.js";
import { committedBlobHashes } from "./committed-blob-hashes.js";
import { workingTreeHash } from "./integration-target-discard.js";
import { canonicalDocumentLayout } from "./canonical-layout.js";
import {
  judgedAnew,
  parkedSources,
  type ParkedConvergenceSource,
  type ParkedSourceStage,
  type ParkedTargetObservation,
} from "./parked-source-record.js";

export {
  boundedReviewReasons,
  type ParkedConvergenceSource,
  type ParkedTargetObservation,
} from "./parked-source-record.js";

/**
 * ADR-0479: every other source, stage, and projection finished, and only parked sources keep the
 * obligation from baseline currency. Each parked source names its exact bytes and review reasons.
 */
export const KNOWLEDGE_SOURCES_PARKED = "knowledge_sources_parked";

/** A rejected source is generated at most this many times for one exact content hash. */
export const MAXIMUM_SOURCE_GENERATION_ATTEMPTS = 3;

const MAXIMUM_PARKED_SOURCES = 256;

function key(item: Pick<ParkedConvergenceSource, "stage" | "path">): string {
  return `${item.stage}\0${item.path}`;
}

/**
 * Sources this obligation parked, in stage data written by the stage that parked them, without
 * those the current logic judges anew.
 */
export function obligationParkedSources(state: KnowledgeConvergenceInput) {
  return parkedSources(state.stageData.parkedSources).filter((item) => !judgedAnew(item));
}

/** Sources this obligation parked under earlier logic that the current logic judges anew. */
export function readmittedByCurrentLogic(state: KnowledgeConvergenceInput) {
  return parkedSources(state.stageData.parkedSources).filter(judgedAnew);
}

/** Merges by stage and path; a newer parking of the same source replaces the older one. */
export function mergeParkedSources(
  current: readonly ParkedConvergenceSource[],
  added: readonly ParkedConvergenceSource[],
): ParkedConvergenceSource[] {
  const merged = new Map(current.map((item) => [key(item), item]));
  for (const item of added) merged.set(key(item), item);
  return [...merged.values()]
    .sort((left, right) => inOneOrder(key(left), key(right)))
    .slice(0, MAXIMUM_PARKED_SOURCES);
}

function parkedDependency(state: KnowledgeConvergenceInput, items: ParkedConvergenceSource[]) {
  return {
    schemaVersion: 1,
    kind: "parked_sources",
    code: KNOWLEDGE_SOURCES_PARKED,
    snapshotHash: state.snapshotHash,
    delegationHash: state.baseline.delegationHash,
    sources: items,
  };
}

async function readDependency(artifacts: ArtifactStore, hash: unknown) {
  if (typeof hash !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(hash)) return null;
  try {
    const bytes = await artifacts.get(`lervo-cas://sha256/${hash.slice(7)}`);
    if (sha256(bytes) !== hash) return null;
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) as {
      code?: unknown;
      sources?: unknown;
    };
  } catch {
    return null;
  }
}

/**
 * A `target_diverged` source stays parked only while every recorded target keeps the ref, `HEAD`,
 * and working-tree bytes that parked it. A commit, a ref move, or an edit of the target readmits it.
 */
async function targetsUnchanged(
  repositoryRoot: string | undefined,
  targets: readonly ParkedTargetObservation[],
): Promise<boolean> {
  if (repositoryRoot === undefined || targets.length === 0) return true;
  const paths = (ref: string) => targets.filter((t) => t.ref === ref).map((t) => t.path);
  const observed = new Map<string, Map<string, string | null> | null>();
  for (const ref of new Set(targets.map((target) => target.ref))) {
    const commit = await resolveIntegrationTarget(repositoryRoot, ref).catch(() => null);
    observed.set(
      ref,
      commit === null ? null : await committedBlobHashes(repositoryRoot, commit, paths(ref)),
    );
  }
  const heads = await committedBlobHashes(
    repositoryRoot,
    "HEAD",
    targets.map((target) => target.path),
  );
  for (const target of targets) {
    const atRef = observed.get(target.ref);
    if (
      atRef === null ||
      atRef === undefined ||
      (atRef.get(target.path) ?? null) !== target.observedHash ||
      (heads.get(target.path) ?? null) !== target.headHash ||
      (await workingTreeHash(repositoryRoot, target.path)) !== target.preimageHash
    )
      return false;
  }
  return true;
}

/**
 * The latest parked attention of an earlier obligation, still bound to the current bytes. A source
 * whose content changed is admitted again, so editing a parked document is the recovery. A source
 * parked by target divergence is also readmitted when its target bytes change.
 */
export async function carriedParkedSources(
  storage: {
    events: OutboxStore;
    artifacts: ArtifactStore;
    paths?: { repositoryRoot: string };
  },
  state: KnowledgeConvergenceInput,
): Promise<ParkedConvergenceSource[]> {
  let latest: string | null = null;
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({
      afterSeq,
      limit: 1_000,
      types: ["repository.knowledge.stage.recorded"],
    });
    if (page.length === 0) break;
    for (const event of page) {
      afterSeq = event.seq;
      const payload = event.payload as { failureCode?: unknown; dependencyHash?: unknown };
      if (payload.failureCode === KNOWLEDGE_SOURCES_PARKED) latest = String(payload.dependencyHash);
    }
  }
  const dependency = await readDependency(storage.artifacts, latest);
  if (dependency?.code !== KNOWLEDGE_SOURCES_PARKED) return [];
  return boundParkedSources(
    storage.paths?.repositoryRoot,
    parkedSources(dependency.sources),
    state.baseline.sources,
  );
}

/**
 * Parked sources that still bind the given bytes. A changed source, a changed layout capacity,
 * changed target bytes, or new logic after a verification or answer refusal readmits it; a lifecycle
 * plan stays parked by its own plan hash.
 */
export async function boundParkedSources(
  root: string | undefined,
  items: readonly ParkedConvergenceSource[],
  baselineSources: readonly { path: string; contentHash: string }[],
): Promise<ParkedConvergenceSource[]> {
  const sources = new Map(baselineSources.map((source) => [source.path, source]));
  const carried = items.filter(
    (item) =>
      !judgedAnew(item) &&
      (item.stage === "lifecycle" || sources.get(item.path)?.contentHash === item.contentHash),
  );
  const kept: ParkedConvergenceSource[] = [];
  const capacityHash =
    root !== undefined && carried.some((item) => item.layoutCapacityHash !== undefined)
      ? (await canonicalDocumentLayout(root)).capacityHash
      : undefined;
  for (const item of carried) {
    if (
      root !== undefined &&
      item.layoutCapacityHash !== undefined &&
      item.layoutCapacityHash !== capacityHash
    )
      continue;
    if (item.targets === undefined || (await targetsUnchanged(root, item.targets))) kept.push(item);
  }
  return kept;
}

/** Parked sources of one stage that still bind the given current bytes. */
export function parkedPaths(
  items: readonly ParkedConvergenceSource[],
  stage: ParkedSourceStage,
  currentHash: (path: string) => string | undefined,
): Set<string> {
  return new Set(
    items
      .filter((item) => item.stage === stage && currentHash(item.path) === item.contentHash)
      .map((item) => item.path),
  );
}

/** The final, precise attention: everything else is done, and these exact sources remain. */
export async function parkedSourcesAttention(
  artifacts: ArtifactStore,
  state: KnowledgeConvergenceInput,
  items: ParkedConvergenceSource[],
): Promise<KnowledgeConvergenceStageResult> {
  return waitingConvergenceStage({
    artifacts,
    state,
    kind: "attention_required",
    reason: KNOWLEDGE_SOURCES_PARKED,
    dependency: parkedDependency(state, items),
  });
}

/**
 * Adds the parked sources of the active obligation's exact private dependency to an owner-local
 * status. Reviewer text stays private; the status names paths, causes, attempts, and the
 * suite command that failed.
 */
export async function withParkedSourcesStatus(
  storage: Pick<ProjectStorage, "artifacts" | "events">,
  status: KnowledgeConvergenceStatus,
  replay: KnowledgeConvergenceReplay = () => replayKnowledgeConvergence(storage.events),
): Promise<KnowledgeConvergenceStatus> {
  if (status.reason !== KNOWLEDGE_SOURCES_PARKED) return status;
  const active = replay().find((row) => row.outcome === null);
  const dependency = await readDependency(
    storage.artifacts,
    active?.latest?.payload.dependencyHash,
  );
  if (dependency?.code !== KNOWLEDGE_SOURCES_PARKED || !Array.isArray(dependency.sources))
    return status;
  const sources = parkedSources(dependency.sources);
  return {
    ...status,
    parked: {
      count: sources.length,
      sources: sources.map(({ stage, path, reason, attempts, verification }) => ({
        stage,
        path,
        reason,
        attempts,
        ...(verification === undefined ? {} : { failedCommand: verification.failedCommand }),
      })),
    },
  };
}
