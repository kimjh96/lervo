import type { ArtifactStore } from "@lervo/storage-contract";

import { canonicalJson, sha256 } from "./integrity.js";
import type {
  KnowledgeConvergenceBaseline,
  KnowledgeConvergenceInput,
  KnowledgeConvergenceStageResult,
} from "./knowledge-convergence-contract.js";

/**
 * ADR-0667: whether discovery opens new obligations in the digest-referenced form. Readers of
 * both forms ship first with this off, so a host that rolls back lands on a release that reads
 * every form this one wrote. The next release turns it on.
 */
export const CONVERGENCE_DIGEST_REFERENCES_WRITABLE = false;

/**
 * A stage data entry whose canonical JSON reaches this many bytes is stored once by digest in
 * the referenced form. It is part of the form's identity: changing it changes every input hash,
 * so a different bound needs a new marker.
 */
export const CONVERGENCE_REFERENCED_STAGE_DATA_BYTES = 16 * 1024;

const HASH = /^sha256:[a-f0-9]{64}$/u;
const MAXIMUM_PART_BYTES = 16 * 1024 * 1024;
const encoder = new TextEncoder();

function invalid(): never {
  throw Object.assign(new Error("The convergence artifact reference is invalid."), {
    code: "knowledge_job_source_invalid",
  });
}

/** The stored form of one input and the bodies it names by digest, parts first. */
function storedConvergenceInput(state: KnowledgeConvergenceInput): {
  stored: unknown;
  parts: string[];
} {
  if (state.baselineArtifactHash === undefined) return { stored: state, parts: [] };
  const parts = [canonicalJson(state.baseline)];
  if (sha256(parts[0]!) !== state.baselineArtifactHash) invalid();
  const stageData: Record<string, unknown> = {};
  const stageDataArtifactHashes: Record<string, string> = {};
  for (const [key, value] of Object.entries(state.stageData)) {
    if (value === undefined) continue;
    const body = canonicalJson(value);
    if (encoder.encode(body).byteLength < CONVERGENCE_REFERENCED_STAGE_DATA_BYTES) {
      stageData[key] = value;
      continue;
    }
    parts.push(body);
    stageDataArtifactHashes[key] = sha256(body);
  }
  const { baseline: _baseline, ...rest } = state;
  return { stored: { ...rest, stageData, stageDataArtifactHashes }, parts };
}

/** The content hash an input is stored under; an embedded-form input hashes as it always has. */
export function convergenceInputArtifactHash(state: KnowledgeConvergenceInput): string {
  return sha256(canonicalJson(storedConvergenceInput(state).stored));
}

/** Stores the parts before the input that names them, so a stored input never names a gap. */
export async function putConvergenceInput(
  artifacts: Pick<ArtifactStore, "put">,
  state: KnowledgeConvergenceInput,
): Promise<{ contentHash: string }> {
  const { stored, parts } = storedConvergenceInput(state);
  for (const part of parts) await artifacts.put(part);
  return artifacts.put(canonicalJson(stored));
}

/** A newly opened obligation's first input, in the embedded or the referenced form. */
export function openedConvergenceInput(
  base: Omit<KnowledgeConvergenceInput, "baselineArtifactHash">,
  referenced: boolean,
): KnowledgeConvergenceInput {
  return referenced
    ? { ...base, baselineArtifactHash: sha256(canonicalJson(base.baseline)) }
    : { ...base };
}

async function readPart(artifacts: Pick<ArtifactStore, "get">, hash: unknown): Promise<unknown> {
  if (typeof hash !== "string" || !HASH.test(hash)) invalid();
  // A store failure, such as an absent object, propagates with its own code.
  const bytes = await artifacts.get(`lervo-cas://sha256/${hash.slice(7)}`);
  if (!bytes || bytes.byteLength > MAXIMUM_PART_BYTES || sha256(bytes) !== hash) invalid();
  try {
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return invalid();
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Reads either stored form of an input. An embedded input returns as it is; a referenced one gets
 * its baseline and stage data entries back after each part's digest is checked.
 */
export async function resolveConvergenceInput(
  artifacts: Pick<ArtifactStore, "get">,
  value: unknown,
): Promise<unknown> {
  const stored = record(value);
  if (stored === null || "baseline" in stored || !("baselineArtifactHash" in stored)) return value;
  const references = record(stored.stageDataArtifactHashes);
  const inline = record(stored.stageData);
  if (references === null || inline === null) invalid();
  const stageData: Record<string, unknown> = { ...inline };
  for (const [key, hash] of Object.entries(references)) {
    if (key in stageData) invalid();
    stageData[key] = await readPart(artifacts, hash);
  }
  const baseline = (await readPart(
    artifacts,
    stored.baselineArtifactHash,
  )) as KnowledgeConvergenceBaseline;
  const { stageDataArtifactHashes: _references, ...rest } = stored;
  return { ...rest, baseline, stageData };
}

/**
 * Stores the record a convergence assignment keeps as its result. A referenced obligation names
 * its result input by digest (`inputReference`) instead of embedding a second copy of it.
 */
export async function putConvergenceStageResult(
  artifacts: Pick<ArtifactStore, "put">,
  result: KnowledgeConvergenceStageResult,
): Promise<{ contentHash: string }> {
  if (result.input.baselineArtifactHash === undefined) return artifacts.put(canonicalJson(result));
  const stored = await putConvergenceInput(artifacts, result.input);
  const { input: _input, ...rest } = result;
  return artifacts.put(
    canonicalJson({
      ...rest,
      obligationId: result.input.obligationId,
      inputReference: stored.contentHash,
    }),
  );
}

/**
 * Restores the `input` that a record names by `inputReference`; any other record is unchanged. A
 * stage result's `obligationId` exists only for retention's classifier and is dropped again.
 */
export async function resolveConvergenceInputReference(
  artifacts: Pick<ArtifactStore, "get">,
  value: unknown,
): Promise<unknown> {
  const stored = record(value);
  if (stored === null || "input" in stored || !("inputReference" in stored)) return value;
  const input = await resolveConvergenceInput(
    artifacts,
    await readPart(artifacts, stored.inputReference),
  );
  const { inputReference: _reference, ...rest } = stored;
  if (!("kind" in rest)) delete rest.obligationId;
  return { ...rest, input };
}

/** Reads one obligation's input by digest and checks that it belongs to that obligation. */
export async function loadConvergenceInput(
  artifacts: Pick<ArtifactStore, "get">,
  hash: string,
  projectId: string,
  obligationId: string,
): Promise<KnowledgeConvergenceInput> {
  if (!/^sha256:[a-f0-9]{64}$/u.test(hash))
    throw new Error("The convergence input coordinate is invalid.");
  const bytes = await artifacts.get(`lervo-cas://sha256/${hash.slice(7)}`);
  if (bytes.byteLength > 16 * 1024 * 1024 || sha256(bytes) !== hash)
    throw new Error("The convergence input artifact is invalid.");
  // ADR-0667: a referenced input reads back with its baseline and large stage data entries.
  const value = (await resolveConvergenceInput(
    artifacts,
    JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)),
  )) as KnowledgeConvergenceInput;
  if (
    value.schemaVersion !== 1 ||
    value.obligationId !== obligationId ||
    value.baseline?.projectId !== projectId ||
    !Array.isArray(value.receipts) ||
    value.stageData === null ||
    typeof value.stageData !== "object"
  )
    throw new Error("The convergence input identity is invalid.");
  return value;
}
