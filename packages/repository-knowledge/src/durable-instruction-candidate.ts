import type { GroundedDurableInstruction, DurableInstructionPlan } from "./durable-instruction.js";
import {
  validRestatedWords,
  type DurableInstructionRestatedWords,
} from "./durable-instruction-restated-words.js";
import { MAXIMUM_REPLACED_RULES } from "./durable-instruction-replacement.js";
import {
  MAXIMUM_RULE_EXCEPTION_BYTES,
  MAXIMUM_RULE_STATEMENT_BYTES,
  MAXIMUM_RULE_TITLE_BYTES,
} from "./durable-instruction-text.js";
import { sha256, stableId } from "./integrity.js";
import {
  validKnowledgeRuleHeldKept,
  type KnowledgeRuleHeldKept,
} from "./knowledge-rule-held-kept.js";
import { RepositoryKnowledgeError } from "./types.js";

/** Where an owner rule entered intake: the explicit command, a terminal prompt, or a conversation. */
export type DurableInstructionCaptureSource =
  "explicit_intake" | "terminal_prompt" | "conversation";

/**
 * A rule the statement's classifier listed but did not name, which the conflict check found the
 * statement supersedes (rule lifecycle, "The later statement"). The apply supersedes it in the
 * rule's version only while the rule still has the text the check judged.
 */
export interface DurableInstructionCheckedSupersede {
  ruleId: string;
  /** The sha256 digest of the older rule's text the check judged. */
  olderContentHash: string;
  reason: "newer_statement" | "merged";
  /** The check's reference and the digests of the sentences it cited, never the sentences. */
  evidenceRefs: string[];
}

export interface DurableInstructionCandidate {
  schemaVersion: 1;
  candidateId: string;
  projectId: string;
  provider: "codex" | "claude";
  sourceSnapshotId: string;
  requestDigest: string;
  resolverResultDigest: string;
  planId: string;
  ruleId: string;
  targetPath: string;
  proposedContentHash: string;
  proposedMarkdown: string;
  instruction: GroundedDurableInstruction;
  reasonIds: string[];
  createdAt: string;
  /** Instruction-catalog digest at creation; review binds to it instead of the whole snapshot. */
  instructionCatalogDigest?: string;
  captureSource?: DurableInstructionCaptureSource;
  /** The ADR-0467 capture record that produced this candidate, when it was captured. */
  captureId?: string;
  checkedSupersedes?: DurableInstructionCheckedSupersede[];
  /**
   * The held rules the conflict check kept in force, with why (ADR-0782). The apply records them
   * in the rule's profile, in the statement's version.
   */
  checkedKept?: KnowledgeRuleHeldKept[];
  /**
   * The generated rule this one states again from the same owner words (ADR-0809, ADR-0938). Its
   * text need not name that rule, so the apply reads here what it replaces, as planning did.
   */
  restates?: string;
  /** Present only with `restates`; a candidate stored before ADR-0938 recorded it has none. */
  restatedWords?: DurableInstructionRestatedWords;
}

export interface DurableInstructionCandidateInspection extends DurableInstructionCandidate {
  candidateHash: string;
  artifactPath: string;
}

export const durableInstructionCandidateId = /^kinstruction_[a-f0-9]{24}$/u;
/** Room for the rule's text and for every rule the check may have been given. */
export const maximumDurableInstructionCandidateBytes = 32 * 1024;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const SNAPSHOT_ID = /^ksnap_[a-f0-9]{24}$/u;
const RULE_ID = /^rule_[a-f0-9]{24}$/u;
const GENERATED_RULE_PATH = /^docs\/instructions\/generated\/rule_[a-f0-9]{24}\.md$/u;
const PLAN_ID = /^kinstructionplan_[a-f0-9]{24}$/u;
const REASON_ID = /^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/u;

const CAPTURE_ID = /^kcap_[a-f0-9]{24}$/u;
const EVIDENCE_REF = /^(?:evt_[A-Za-z0-9_]{1,64}|sha256:[a-f0-9]{64})$/u;
const optionalCandidateKeys = [
  "instructionCatalogDigest",
  "captureSource",
  "captureId",
  "checkedSupersedes",
  "checkedKept",
  "restates",
  "restatedWords",
] as const;

function exactKeys(
  value: object,
  expected: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  return (
    expected.every((key) => keys.includes(key)) &&
    keys.every((key) => expected.includes(key) || optional.includes(key))
  );
}

function validCheckedSupersedes(candidate: DurableInstructionCandidate): boolean {
  const entries = candidate.checkedSupersedes;
  if (entries === undefined) return true;
  return (
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.length <= 16 &&
    new Set(entries.map((entry) => entry?.ruleId)).size === entries.length &&
    entries.every(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        exactKeys(entry, ["ruleId", "olderContentHash", "reason", "evidenceRefs"]) &&
        RULE_ID.test(entry.ruleId) &&
        entry.ruleId !== candidate.ruleId &&
        HASH.test(entry.olderContentHash) &&
        (entry.reason === "newer_statement" || entry.reason === "merged") &&
        Array.isArray(entry.evidenceRefs) &&
        entry.evidenceRefs.length > 0 &&
        entry.evidenceRefs.length <= 16 &&
        entry.evidenceRefs.every((ref) => typeof ref === "string" && EVIDENCE_REF.test(ref)),
    )
  );
}

/** A kept list is never empty, and names no rule the check also found superseded. */
function validCheckedKept(candidate: DurableInstructionCandidate): boolean {
  const kept = candidate.checkedKept;
  if (kept === undefined) return true;
  const superseded = new Set((candidate.checkedSupersedes ?? []).map((entry) => entry.ruleId));
  return (
    validKnowledgeRuleHeldKept(kept, candidate.ruleId) &&
    kept.length > 0 &&
    kept.every((entry) => !superseded.has(entry.ruleId))
  );
}

/** The restated rule is another generated rule, and one the instruction lists as replaced. */
function validRestates(candidate: DurableInstructionCandidate): boolean {
  const { restates } = candidate;
  return (
    restates === undefined ||
    (typeof restates === "string" &&
      GENERATED_RULE_PATH.test(restates) &&
      restates !== candidate.targetPath &&
      candidate.instruction?.replaces?.includes(restates) === true)
  );
}

function validOptionalCandidateFields(candidate: DurableInstructionCandidate): boolean {
  return (
    validRestates(candidate) &&
    (candidate.restatedWords === undefined ||
      (candidate.restates !== undefined && validRestatedWords(candidate.restatedWords))) &&
    validCheckedSupersedes(candidate) &&
    validCheckedKept(candidate) &&
    (candidate.instructionCatalogDigest === undefined ||
      HASH.test(candidate.instructionCatalogDigest)) &&
    (candidate.captureSource === undefined ||
      ["explicit_intake", "terminal_prompt", "conversation"].includes(candidate.captureSource)) &&
    (candidate.captureId === undefined ||
      (typeof candidate.captureId === "string" &&
        CAPTURE_ID.test(candidate.captureId) &&
        candidate.captureSource !== undefined &&
        candidate.captureSource !== "explicit_intake"))
  );
}

function safeScopePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    path.length <= 500 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

function validReplaces(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= MAXIMUM_REPLACED_RULES &&
      value.every((path) => typeof path === "string" && safeScopePath(path)) &&
      new Set(value).size === value.length)
  );
}

/**
 * ADR-0561: a stored candidate is any grounded rule. Risk, operation, conflict, confidence, and
 * authority are classification, not admission; only the shape and bounds are validated here.
 */
function validInstruction(value: unknown): value is GroundedDurableInstruction {
  const item = value as GroundedDurableInstruction | null;
  return (
    item !== null &&
    typeof item === "object" &&
    exactKeys(
      item,
      [
        "disposition",
        "speechAct",
        "authority",
        "durability",
        "operation",
        "scope",
        "title",
        "statement",
        "exceptions",
        "risk",
        "conflict",
        "confidence",
        "reasonIds",
      ],
      ["replaces"],
    ) &&
    (item.disposition === "canonical" || item.disposition === "pending") &&
    ["explicit_user", "inferred"].includes(item.authority) &&
    ["none", "add", "replace", "remove"].includes(item.operation) &&
    ["low", "high", "unknown"].includes(item.risk) &&
    ["none", "covered", "possible", "unknown"].includes(item.conflict) &&
    ["high", "medium", "low"].includes(item.confidence) &&
    ["repository", "paths", "unspecified"].includes(item.scope.kind) &&
    exactKeys(item.scope, ["kind", "paths"]) &&
    Array.isArray(item.scope.paths) &&
    item.scope.paths.length <= 16 &&
    item.scope.paths.every(safeScopePath) &&
    new Set(item.scope.paths).size === item.scope.paths.length &&
    typeof item.title === "string" &&
    item.title.length > 0 &&
    Buffer.byteLength(item.title) <= MAXIMUM_RULE_TITLE_BYTES &&
    typeof item.statement === "string" &&
    item.statement.length > 0 &&
    Buffer.byteLength(item.statement) <= MAXIMUM_RULE_STATEMENT_BYTES &&
    Array.isArray(item.exceptions) &&
    item.exceptions.length <= 16 &&
    item.exceptions.every(
      (entry) =>
        typeof entry === "string" &&
        entry.length > 0 &&
        Buffer.byteLength(entry) <= MAXIMUM_RULE_EXCEPTION_BYTES,
    ) &&
    Array.isArray(item.reasonIds) &&
    item.reasonIds.length <= 8 &&
    item.reasonIds.every((entry) => typeof entry === "string" && REASON_ID.test(entry)) &&
    new Set(item.reasonIds).size === item.reasonIds.length &&
    validReplaces(item.replaces)
  );
}

export function validateDurableInstructionCandidate(value: unknown): DurableInstructionCandidate {
  const candidate = value as DurableInstructionCandidate | null;
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    !exactKeys(
      candidate,
      [
        "schemaVersion",
        "candidateId",
        "projectId",
        "provider",
        "sourceSnapshotId",
        "requestDigest",
        "resolverResultDigest",
        "planId",
        "ruleId",
        "targetPath",
        "proposedContentHash",
        "proposedMarkdown",
        "instruction",
        "reasonIds",
        "createdAt",
      ],
      optionalCandidateKeys,
    ) ||
    !validOptionalCandidateFields(candidate) ||
    candidate.schemaVersion !== 1 ||
    !durableInstructionCandidateId.test(candidate.candidateId) ||
    !/^prj_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u.test(candidate.projectId) ||
    !["codex", "claude"].includes(candidate.provider) ||
    !SNAPSHOT_ID.test(candidate.sourceSnapshotId) ||
    !HASH.test(candidate.requestDigest) ||
    !HASH.test(candidate.resolverResultDigest) ||
    !PLAN_ID.test(candidate.planId) ||
    !RULE_ID.test(candidate.ruleId) ||
    candidate.targetPath !== `docs/instructions/generated/${candidate.ruleId}.md` ||
    !HASH.test(candidate.proposedContentHash) ||
    typeof candidate.proposedMarkdown !== "string" ||
    Buffer.byteLength(candidate.proposedMarkdown) > 8 * 1024 ||
    sha256(candidate.proposedMarkdown) !== candidate.proposedContentHash ||
    !validInstruction(candidate.instruction) ||
    !Array.isArray(candidate.reasonIds) ||
    candidate.reasonIds.length > 8 ||
    candidate.reasonIds.some((item) => typeof item !== "string" || !REASON_ID.test(item)) ||
    typeof candidate.createdAt !== "string" ||
    Number.isNaN(Date.parse(candidate.createdAt)) ||
    new Date(candidate.createdAt).toISOString() !== candidate.createdAt ||
    stableId("kinstruction", {
      projectId: candidate.projectId,
      sourceSnapshotId: candidate.sourceSnapshotId,
      planId: candidate.planId,
      proposedContentHash: candidate.proposedContentHash,
    }) !== candidate.candidateId
  )
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The durable-instruction candidate record is invalid.",
    );
  return candidate;
}

export function createDurableInstructionCandidate(input: {
  plan: DurableInstructionPlan;
  provider: "codex" | "claude";
  sourceSnapshotId: string;
  instruction: GroundedDurableInstruction;
  now: Date;
  instructionCatalogDigest?: string;
  capture?: { source: "terminal_prompt" | "conversation"; captureId: string };
  checkedSupersedes?: readonly DurableInstructionCheckedSupersede[];
  checkedKept?: readonly KnowledgeRuleHeldKept[];
  restates?: string;
  restatedWords?: DurableInstructionRestatedWords;
}): DurableInstructionCandidate {
  const operation = input.plan.operations[0];
  if (
    input.plan.status !== "ready" ||
    input.plan.ruleId === null ||
    input.plan.targetPath === null ||
    operation?.path !== input.plan.targetPath ||
    !["create", "update", "unchanged"].includes(operation.action) ||
    operation.content === undefined ||
    !validInstruction(input.instruction) ||
    !SNAPSHOT_ID.test(input.sourceSnapshotId)
  )
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "Only a ready durable-instruction plan can become a stored candidate.",
    );
  const candidateId = stableId("kinstruction", {
    projectId: input.plan.projectId,
    sourceSnapshotId: input.sourceSnapshotId,
    planId: input.plan.planId,
    proposedContentHash: operation.desiredHash,
  });
  return {
    schemaVersion: 1,
    candidateId,
    projectId: input.plan.projectId,
    provider: input.provider,
    sourceSnapshotId: input.sourceSnapshotId,
    requestDigest: input.plan.requestDigest,
    resolverResultDigest: input.plan.resolverResultDigest,
    planId: input.plan.planId,
    ruleId: input.plan.ruleId,
    targetPath: input.plan.targetPath,
    proposedContentHash: operation.desiredHash,
    proposedMarkdown: operation.content,
    instruction: input.instruction,
    reasonIds: [...input.plan.reasonIds],
    createdAt: input.now.toISOString(),
    ...(input.instructionCatalogDigest === undefined
      ? {}
      : { instructionCatalogDigest: input.instructionCatalogDigest }),
    ...(input.capture === undefined
      ? {}
      : { captureSource: input.capture.source, captureId: input.capture.captureId }),
    ...(input.checkedSupersedes === undefined || input.checkedSupersedes.length === 0
      ? {}
      : { checkedSupersedes: input.checkedSupersedes.map((entry) => ({ ...entry })) }),
    // Empty lists are left out, so a candidate without them keeps its shape and ID.
    ...(input.checkedKept === undefined || input.checkedKept.length === 0
      ? {}
      : { checkedKept: input.checkedKept.map((entry) => ({ ...entry })) }),
    ...(input.restates === undefined ? {} : { restates: input.restates }),
    ...(input.restatedWords === undefined ? {} : { restatedWords: input.restatedWords }),
  };
}
