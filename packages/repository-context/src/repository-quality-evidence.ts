import { createHash } from "node:crypto";
import {
  documentIdForPath,
  evidencePassages,
  isGeneratedInstructionPath,
  packInstructionSources,
  readRepositoryFile,
  type InstructionSource,
  type ContextQualitySourceBytes,
  MAX_CONTEXT_SOURCE_BYTES,
} from "@lervo/context";
import { canonicalHash } from "@lervo/search";
import {
  MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS,
  type ContextQualityEvidence,
  type ContextQualityRequest,
} from "@lervo/schemas";
import type { EvidenceOmission } from "./evidence-omission.js";
import { evidencePassageBytes } from "./evidence-passage-text.js";
import { rankEvidencePassages, type PassageDocument } from "./evidence-passage-ranking.js";

export interface QualityCandidate {
  path: string;
  contentHash: string;
}
/** One whole passage of a recommended document, with the headings it stands under. */
export interface QualityPassage {
  path: string;
  contentHash: string;
  headings: readonly string[];
  content: string;
  sections: ContextQualityEvidence["sections"];
}

const hash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export async function prepareRepositoryQualityEvidence(input: {
  root: string;
  request: ContextQualityRequest;
  instructions: readonly InstructionSource[];
  candidates: readonly QualityCandidate[];
  instructionMaximumBytes: number;
  evidenceMaximumBytes: number;
  retrieval: "completed" | "not_run" | "unavailable";
}) {
  const request = input.request;
  const ownerSources = input.instructions.filter((source) =>
    isGeneratedInstructionPath(source.path),
  );
  const instructions = packInstructionSources({
    sources: ownerSources,
    targetDigest: canonicalHash(request.task),
    maximumBytes: input.instructionMaximumBytes,
  });
  const prepared = new Set(instructions.preparedPaths);
  const sources: ContextQualitySourceBytes[] = [];
  const sections: ContextQualityEvidence["sections"] = [];
  const obligations: ContextQualityEvidence["obligations"] = [];
  for (const source of input.instructions) {
    if (!source.content.length) continue;
    const sourceId = documentIdForPath(source.path);
    const bytes = Buffer.from(source.content);
    sources.push({ sourceId, bytes });
    const ruleId = `rule_${sourceId}`;
    obligations.push({
      ruleId,
      sourceId,
      sourceHash: source.contentHash,
      byteStart: 0,
      byteEnd: bytes.length,
      locator: "complete instruction including conditions and exceptions",
      authorityClass: isGeneratedInstructionPath(source.path)
        ? "reviewed_scope"
        : "provider_instruction",
      scopeDigest: request.scopeDigest,
      disposition: source.applicability,
      conditionRefs: [],
      exceptionRefs: [],
      verificationDefinition: "manual_source_review_v1",
    });
    // Native instruction loading belongs to the provider. Only bodies actually packed here count.
    if (isGeneratedInstructionPath(source.path) && prepared.has(source.path))
      sections.push({
        sourceId,
        sourceHash: source.contentHash,
        byteStart: 0,
        byteEnd: bytes.length,
        sectionHash: source.contentHash,
        locator: "full source",
        role: "obligation",
        required: true,
        ruleIds: [ruleId],
      });
  }
  const { passages, omittedPassages, evidenceSources, evidenceSections } =
    await selectRepositoryPassages({
      ...input,
      instructionSourceIds: new Set(sources.map(({ sourceId }) => sourceId)),
      // Evidence takes what the observation's bound leaves after every instruction (ADR-0819).
      maximumSources: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS - sources.length,
      maximumSections: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS - sections.length,
    });
  sources.push(...evidenceSources);
  sections.push(...evidenceSections);
  const evidence: ContextQualityEvidence = {
    applicability: "complete",
    obligations,
    sections,
    corpusCoverage: {
      sourceSnapshotId: request.sourceSnapshotId,
      scopeDigest: request.scopeDigest,
      disposition: "unobserved",
      discovered: null,
      eligible: null,
      indexed: null,
      excluded: null,
      unavailable: null,
    },
    retrieval: {
      disposition: input.retrieval,
      resultDigest: input.retrieval === "completed" ? canonicalHash(input.candidates) : null,
    },
    selectedEvidenceCount: input.candidates.length,
    tokenCount: null,
    retrievalReceiptRefs: [],
  };
  return {
    evidence,
    sources,
    passages,
    omittedPassages,
    instructions,
    observedSources: sources.map((source) => ({
      sourceId: source.sourceId,
      contentHash: hash(source.bytes),
    })),
  };
}

/**
 * The best passages of the candidates for the request, whole, the best one first, until the bytes
 * or the observation's bound are used up. A passage takes the bytes it is shown in, its path and
 * headings with it, since an answer of short passages is mostly headings. Every candidate either has a passage or is named with
 * the reason it has none.
 */
async function selectRepositoryPassages(input: {
  root: string;
  request: ContextQualityRequest;
  candidates: readonly QualityCandidate[];
  evidenceMaximumBytes: number;
  instructionSourceIds: ReadonlySet<string>;
  maximumSources: number;
  maximumSections: number;
}) {
  const bytesOf = new Map<string, Uint8Array>();
  const documents: PassageDocument[] = [];
  const omissions = new Map<string, EvidenceOmission>();
  for (const { path, contentHash } of input.candidates) {
    const sourceId = documentIdForPath(path);
    if (input.instructionSourceIds.has(sourceId)) {
      omissions.set(path, { path, reason: "evidence_instruction_source" });
      continue;
    }
    omissions.set(path, { path, reason: "evidence_rank_limit" });
    const bytes = await readRepositoryFile(input.root, path, MAX_CONTEXT_SOURCE_BYTES);
    const { passages } = evidencePassages({ bytes, expectedHash: contentHash });
    bytesOf.set(sourceId, bytes);
    documents.push({ sourceId, path, contentHash, passages });
  }
  let remaining = input.evidenceMaximumBytes;
  const passages: QualityPassage[] = [];
  const evidenceSources = new Map<string, ContextQualitySourceBytes>();
  const { ranked, notRanked } = rankEvidencePassages(input.request.projectedQueries, documents);
  for (const { path } of notRanked) omissions.set(path, { path, reason: "evidence_not_ranked" });
  for (const { document, passage } of ranked) {
    const { path, sourceId, contentHash } = document;
    // The first passage of a document that is left out says why the document has none.
    const leaveOut = (omission: EvidenceOmission) => {
      if (omissions.get(path)?.reason === "evidence_rank_limit") omissions.set(path, omission);
    };
    const shown = { path, headings: passage.headings, content: passage.text };
    const bytes = evidencePassageBytes(shown);
    if (bytes > remaining) {
      leaveOut({ path, reason: "evidence_over_budget", bytes, maximumBytes: remaining });
      continue;
    }
    const newSource = evidenceSources.has(sourceId) ? 0 : 1;
    if (
      passages.length >= input.maximumSections ||
      evidenceSources.size + newSource > input.maximumSources
    ) {
      leaveOut({ path, reason: "evidence_observation_bound" });
      continue;
    }
    omissions.delete(path);
    evidenceSources.set(sourceId, { sourceId, bytes: bytesOf.get(sourceId)! });
    passages.push({
      ...shown,
      contentHash,
      sections: [
        {
          sourceId,
          sourceHash: contentHash,
          byteStart: passage.byteStart,
          byteEnd: passage.byteEnd,
          sectionHash: passage.sectionHash,
          locator: `bytes:${passage.byteStart}`,
          role: "evidence",
          required: false,
          ruleIds: [],
        },
      ],
    });
    remaining -= bytes;
  }
  return {
    passages,
    omittedPassages: [...omissions.values()],
    evidenceSources: [...evidenceSources.values()],
    evidenceSections: passages.flatMap((passage) => passage.sections),
  };
}
