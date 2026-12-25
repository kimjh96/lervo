import { canonicalJson, sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { readConvergenceStageArtifact } from "./convergence-stage-artifact.js";
import type { EventEnvelope } from "@lervo/schemas";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";
import type { CanonicalBatch } from "./canonical-review.js";
import type { CanonicalAssessment } from "./canonical-assessment-contract.js";
import { integratedDraftUndone, type IntegratedDraft } from "./integrated-draft-history.js";
import { ordinaryConvergenceSourceBytes } from "./source-file.js";

type Decision = CanonicalAssessment["decisions"][number];

/** Exact source bytes settled by an independently approved, integrated canonical effect. */
export interface SettledCanonicalDisposition {
  path: string;
  contentHash: string;
  disposition: "no_change" | "covered" | "candidate" | "integrated_draft";
  eventId: string;
}

interface LedgerEntry extends SettledCanonicalDisposition {
  projectId: string;
  policyHash: string;
  references: Decision["canonicalReferences"];
  /** Candidates only: the drafts that carry their requirements, and when they settled. */
  drafted?: { seq: number; paths: string[] };
  /** Integrated drafts only: the exact target bytes the draft replaced. */
  beforeHash?: string | null;
}

interface Ledger {
  afterSeq: number;
  entries: Map<string, LedgerEntry>;
  /** Every integrated draft of each document, oldest first. */
  drafts: Map<string, IntegratedDraft[]>;
  /** The last record that settled a whole baseline `current`. */
  verifiedSeq: number;
}

const ledgers = new WeakMap<OutboxStore, Ledger>();
const key = (path: string, contentHash: string) => `${path}\0${contentHash}`;

/**
 * Absent (`input_unavailable`) and invalid artifacts both leave the source for fresh assessment.
 * Any other read failure is transient and throws, so the ledger never caches it.
 */
async function integratedInput(
  artifacts: ArtifactStore,
  hash: unknown,
): Promise<KnowledgeConvergenceInput | null> {
  const read = await readConvergenceStageArtifact(artifacts, hash);
  return read.state === "available" ? read.value : null;
}

/** Reads both artifacts before recording, so a throwing read records nothing for the event. */
async function recordIntegratedBatch(
  { entries, drafts }: Ledger,
  artifacts: ArtifactStore,
  event: EventEnvelope,
  seq: number,
): Promise<void> {
  if (
    event.type !== "repository.knowledge.stage.recorded" ||
    event.payload.stage !== "canonical_integration" ||
    event.payload.state !== "current"
  )
    return;
  const prior = await integratedInput(artifacts, event.payload.inputArtifactHash);
  const batch = prior?.stageData.canonicalBatch as CanonicalBatch | null | undefined;
  const approval = prior?.stageData.canonicalApproval as {
    assessmentHash?: string;
    decision?: string;
    sourceHashes?: string[];
    draftHashes?: string[];
    reviewerAgentId?: string;
    policyHash?: string;
  } | null;
  if (
    !prior ||
    !batch ||
    !approval ||
    prior.obligationId !== event.payload.obligationId ||
    prior.baseline.projectId !== event.projectId ||
    approval.decision !== "approve" ||
    approval.assessmentHash !== sha256(canonicalJson(batch.assessment)) ||
    canonicalJson(approval.sourceHashes) !==
      canonicalJson(batch.sources.map((source) => source.contentHash)) ||
    canonicalJson(approval.draftHashes) !==
      canonicalJson(batch.assessment.drafts.map((draft) => sha256(draft.content))) ||
    !approval.reviewerAgentId ||
    approval.reviewerAgentId === batch.generatorAgentId ||
    approval.policyHash !== prior.baseline.policyHash
  )
    return;
  // Parked batches settle other decisions, but never settle a candidate or an unapplied draft.
  const result = await integratedInput(artifacts, event.payload.resultArtifactHash);
  if (result === null) return;
  const parked = result?.stageData.canonicalTargetParked === approval.assessmentHash;
  const hasCandidates = batch.assessment.decisions.some(
    (decision) => decision.disposition === "candidate",
  );
  for (const decision of batch.assessment.decisions) {
    if (parked && (!hasCandidates || decision.disposition === "candidate")) continue;
    if (decision.disposition === "needs_review") continue;
    const source = batch.sources.find((item) => item.path === decision.path);
    if (source?.contentHash !== decision.contentHash) continue;
    entries.set(key(decision.path, decision.contentHash), {
      path: decision.path,
      contentHash: decision.contentHash,
      disposition: decision.disposition,
      eventId: event.eventId,
      projectId: event.projectId,
      policyHash: approval.policyHash,
      references: decision.canonicalReferences,
      ...(decision.disposition === "candidate"
        ? { drafted: { seq, paths: batch.assessment.drafts.map((draft) => draft.path) } }
        : {}),
    });
  }
  if (parked) return;
  // An integrated draft is reviewed canonical output; assessing its own bytes is circular.
  for (const draft of batch.assessment.drafts) {
    const contentHash = sha256(draft.content);
    entries.set(key(draft.path, contentHash), {
      path: draft.path,
      contentHash,
      disposition: "integrated_draft",
      eventId: event.eventId,
      projectId: event.projectId,
      policyHash: approval.policyHash,
      references: [],
      beforeHash: draft.beforeHash,
    });
    drafts.set(draft.path, [
      ...(drafts.get(draft.path) ?? []),
      { eventId: event.eventId, beforeHash: draft.beforeHash, contentHash },
    ]);
  }
}

/**
 * Integrated approvals outlive the snapshot that produced them. A later baseline excludes exact
 * source bytes already settled, so supersession costs only unfinished work.
 */
async function canonicalDispositionLedger(
  events: OutboxStore,
  artifacts: ArtifactStore,
): Promise<Ledger> {
  const ledger: Ledger = ledgers.get(events) ?? {
    afterSeq: 0,
    entries: new Map(),
    drafts: new Map(),
    verifiedSeq: 0,
  };
  for (;;) {
    const page = events.list({
      afterSeq: ledger.afterSeq,
      limit: 1_000,
      types: ["repository.knowledge.stage.recorded", "repository.knowledge.convergence.recorded"],
    });
    if (!page.length) break;
    for (const event of page) {
      if (event.type === "repository.knowledge.convergence.recorded") {
        if (event.payload.terminalState === "current") ledger.verifiedSeq = event.seq;
      } else await recordIntegratedBatch(ledger, artifacts, event, event.seq);
      // A transient read failure throws above, so the next replay retries this event.
      ledger.afterSeq = event.seq;
    }
  }
  ledgers.set(events, ledger);
  return ledger;
}

/** Coverage stays settled while every quoted canonical passage still exists in current bytes. */
function referencesCurrent(root: string, references: Decision["canonicalReferences"]): boolean {
  const documents = new Map<string, string | null>();
  return references.every((reference) => {
    if (!documents.has(reference.path))
      try {
        documents.set(
          reference.path,
          new TextDecoder("utf8", { fatal: true }).decode(
            ordinaryConvergenceSourceBytes(root, reference.path),
          ),
        );
      } catch {
        documents.set(reference.path, null);
      }
    return documents.get(reference.path)?.includes(reference.quote) === true;
  });
}

/** The document's current hash, null when it does not exist, or undefined when it cannot be read. */
function currentHash(root: string, path: string): string | null | undefined {
  try {
    return sha256(ordinaryConvergenceSourceBytes(root, path));
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? null : undefined;
  }
}

/**
 * ADR-0967: a candidate's requirement lives only in the drafts of its batch. When a reset puts one
 * of those documents back before its draft, the requirement is gone and the source is not settled.
 * After a baseline settled `current`, the same bytes are the owner's own revert, which stands.
 */
function draftedRequirementUndone(root: string, ledger: Ledger, entry: LedgerEntry): boolean {
  if (entry.drafted === undefined || entry.drafted.seq < ledger.verifiedSeq) return false;
  return entry.drafted.paths.some((path) => {
    const current = currentHash(root, path);
    return (
      current !== undefined &&
      integratedDraftUndone(ledger.drafts.get(path) ?? [], entry.eventId, current)
    );
  });
}

/** Return the exact current sources whose semantic disposition is already integrated. */
export async function settledCanonicalDispositions(input: {
  repositoryRoot: string;
  events: OutboxStore;
  artifacts: ArtifactStore;
  projectId: string;
  policyHash: string;
  sources: readonly { path: string; contentHash: string }[];
}): Promise<SettledCanonicalDisposition[]> {
  const ledger = await canonicalDispositionLedger(input.events, input.artifacts);
  return input.sources.flatMap((source) => {
    const entry = ledger.entries.get(key(source.path, source.contentHash));
    if (
      !entry ||
      entry.projectId !== input.projectId ||
      entry.policyHash !== input.policyHash ||
      (entry.disposition === "covered" &&
        !referencesCurrent(input.repositoryRoot, entry.references)) ||
      draftedRequirementUndone(input.repositoryRoot, ledger, entry)
    )
      return [];
    return [
      {
        path: entry.path,
        contentHash: entry.contentHash,
        disposition: entry.disposition,
        eventId: entry.eventId,
      },
    ];
  });
}

/**
 * Drafts whose integration settled `current`, including root apply, keyed by exact
 * `(path, contentHash)` and mapped to the target bytes they replaced.
 */
export async function integratedCanonicalDrafts(
  events: OutboxStore,
  artifacts: ArtifactStore,
): Promise<Map<string, string | null>> {
  const { entries } = await canonicalDispositionLedger(events, artifacts);
  return new Map(
    [...entries]
      .filter(([, entry]) => entry.disposition === "integrated_draft")
      .map(([entryKey, entry]) => [entryKey, entry.beforeHash ?? null]),
  );
}

export const canonicalDraftKey = key;
