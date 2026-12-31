// What every instruction bridge plan is made of, whether the repository keeps the bridge's target or
// Git ignores it: the plan's shape, its canonical entrypoint, its record, and the generated
// knowledge that changes with it.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { resolve } from "node:path";

import { shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import { matchesRecordedStructuralGeneration } from "./recorded-generations.js";
import { conceptRegistryDigests } from "./concept-registry-holds.js";
import type { DurableKnowledgeUserFileOperation } from "./durable-apply.js";
import {
  INSTRUCTION_BRIDGE_DIRECTORY,
  type InstructionBridgeProfile,
} from "./instruction-bridge-record.js";
import type { InstructionBridgeTargetClassification } from "./instruction-bridge-target.js";
import { sha256, stableId } from "./integrity.js";
import type { ConceptRegistryReading } from "./concept-registry-reading.js";
import { structuralConceptDirectory } from "./structural-projection.js";
import {
  RepositoryKnowledgeError,
  type KnowledgeFileOperation,
  type KnowledgeMigrationPlan,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "./types.js";

/** A target the repository keeps, with the bytes the bridge leaves there. */
interface KeptBridgeTarget {
  path: string;
  action: "create" | "update" | "unchanged";
  beforeHash: string | null;
  afterHash: string;
  beforeByteCount: number | null;
  afterByteCount: number;
  classification: InstructionBridgeTargetClassification;
  managedContentHash: string;
}

/** A target Git ignores (ADR-0922): no bytes of it are read, bound, or written. */
interface IgnoredBridgeTarget {
  path: string;
  action: "unchanged";
  beforeHash: null;
  afterHash: null;
  beforeByteCount: null;
  afterByteCount: null;
  classification: "git_ignored";
  managedContentHash: null;
}

export interface KnowledgeInstructionBridgePlan {
  schemaVersion: 1;
  planId: string;
  operationId: string;
  approvalHash: string;
  status: "review_required" | "ready" | "current";
  projectId: string;
  repositoryRoot: string;
  sourceSnapshotId: string;
  afterSourceSnapshotId: string;
  policyHash: string;
  coverage: {
    included: number;
    excluded: number;
    unsupported: number;
    includedBytes: number;
    complete: boolean;
  };
  registryDigest: string;
  afterRegistryDigest: string;
  profile: InstructionBridgeProfile;
  canonical: { path: string; contentHash: string; byteCount: number };
  target: KeptBridgeTarget | IgnoredBridgeTarget;
  bridgeId: string;
  bridgeRecordPath: string;
  createdConceptIds: string[];
  updatedConceptIds: string[];
  deprecatedConceptIds: string[];
  operations: Array<KnowledgeFileOperation | DurableKnowledgeUserFileOperation>;
}

export interface BridgeCanonical {
  contentHash: string;
  content: string;
  byteCount: number;
}

const MAXIMUM_RECORD_BYTES = 64 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

/** A bridge file's bytes, `null` when it is absent; a link, a large or a changing file is refused. */
export async function readOptionalBridgeFile(
  path: string,
  maximumBytes: number,
): Promise<Buffer | null> {
  let handle;
  try {
    try {
      const stats = await lstat(path);
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size > maximumBytes)
        throw new Error("unsafe file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = await handle.stat();
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      !before.isFile() ||
      before.size > maximumBytes ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      bytes.byteLength !== before.size
    )
      throw new Error("file changed");
    return bytes;
  } catch (error) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The instruction bridge file cannot be read safely.",
      undefined,
      { cause: error },
    );
  } finally {
    await handle?.close();
  }
}

export function readBridgeRecord(root: string, path: string): Promise<Buffer | null> {
  return readOptionalBridgeFile(resolve(root, path), MAXIMUM_RECORD_BYTES);
}

/** The canonical entrypoint: a scanned instruction, or an exact recorded Lervo generation. */
export async function readBridgeCanonical(input: {
  root: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  profile: InstructionBridgeProfile;
  policy: RepositoryKnowledgePolicy;
}): Promise<BridgeCanonical> {
  const { root, scan, profile, policy } = input;
  const scannedCanonical = scan.sources.find((item) => item.path === profile.canonicalPath);
  if (
    scannedCanonical?.status === "included" &&
    scannedCanonical.kind === "instruction" &&
    scannedCanonical.contentHash !== null &&
    scannedCanonical.content !== undefined
  ) {
    return {
      contentHash: scannedCanonical.contentHash,
      content: scannedCanonical.content,
      byteCount: scannedCanonical.byteCount,
    };
  }
  const generatedBytes = await readOptionalBridgeFile(
    resolve(root, profile.canonicalPath),
    policy.limits.maxFileBytes,
  );
  const generatedHash = generatedBytes === null ? null : sha256(generatedBytes);
  if (
    generatedBytes === null ||
    generatedHash === null ||
    !(await matchesRecordedStructuralGeneration(root, profile.canonicalPath, generatedHash))
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "Canonical AGENTS.md must be either an included instruction source or an exact recorded Lervo generation.",
    );
  }
  return {
    contentHash: generatedHash,
    content: decoder.decode(generatedBytes),
    byteCount: generatedBytes.byteLength,
  };
}

export function bridgeRecordLocation(
  projectId: string,
  profile: InstructionBridgeProfile,
): { bridgeId: string; bridgeRecordPath: string } {
  const bridgeId = stableId("kbridge", {
    projectId,
    provider: profile.provider,
    canonicalPath: profile.canonicalPath,
    targetPath: profile.targetPath,
  });
  return {
    bridgeId,
    bridgeRecordPath: shardedKnowledgeArtifactPath(INSTRUCTION_BRIDGE_DIRECTORY, bridgeId, "yaml"),
  };
}

/** The structural recompile's operations, refused when the recompile is not ready. */
export function safeBridgeStructuralOperations(
  structural: KnowledgeMigrationPlan,
): KnowledgeMigrationPlan["operations"] {
  if (
    structural.status !== "ready" ||
    structural.operations.some((item) => item.action === "conflict")
  )
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "Generated publications cannot be updated safely after the instruction bridge change.",
      {
        code: "generated_publication_reconciliation_unsafe",
        message:
          "Generated publications cannot be updated safely after the instruction bridge change.",
      },
    );
  return structural.operations;
}

/** The registry digests around a plan's concept changes, and the concepts it creates or updates. */
export async function bridgeConceptChanges(
  root: string,
  registry: ConceptRegistryReading,
  structuralOperations: KnowledgeMigrationPlan["operations"],
) {
  const conceptOperations = structuralOperations.filter(
    (item) => item.path.startsWith(`${structuralConceptDirectory}/`) && item.action !== "conflict",
  );
  const conceptIds = (action: "create" | "update"): string[] =>
    conceptOperations
      .filter((item) => item.action === action)
      .map((item) => item.path.slice(item.path.lastIndexOf("/") + 1, -".yaml".length))
      .sort();
  return {
    ...(await conceptRegistryDigests(
      root,
      registry.concepts,
      conceptOperations,
      registry.contentHashes,
    )),
    createdConceptIds: conceptIds("create"),
    updatedConceptIds: conceptIds("update"),
  };
}
