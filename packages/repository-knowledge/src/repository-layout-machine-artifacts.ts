import { open } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { stringify } from "yaml";

import { KNOWLEDGE_CONCEPT_MAXIMUM_BYTES, REGISTRY_READ_FLAGS } from "./concept-registry-read.js";
import { inventoryKnowledgeArtifactPaths, shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import type { DurableKnowledgeMoveOperation } from "./durable-apply.js";
import { sha256 } from "./integrity.js";
import { legacyNormalizationRecord } from "./normalization-record-version.js";
import { repositoryPathExists } from "./repository-layout-destinations.js";
import type {
  RepositoryLayoutHeldRegistryItem,
  RepositoryLayoutMachineMove,
  RepositoryLayoutMigrationPlan,
} from "./repository-layout-plan.js";
import type { KnowledgeFileOperation } from "./types.js";

/**
 * One registry file's bytes, read as a regular file within its bound that does not change while it
 * is read; otherwise the reason it is held. Never a guessed read.
 */
async function safeRegistryBytes(
  path: string,
  maximumBytes: number,
): Promise<{ bytes: Buffer } | { heldReason: string }> {
  let handle;
  try {
    handle = await open(path, REGISTRY_READ_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { heldReason: code === "ELOOP" ? "a symbolic link" : "not readable" };
  }
  try {
    const before = await handle.stat();
    if (!before.isFile()) return { heldReason: "not a regular file" };
    if (before.size > maximumBytes)
      return { heldReason: `over the ${maximumBytes}-byte registry bound` };
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      bytes.byteLength !== before.size
    )
      return { heldReason: "changed while it was read" };
    return { bytes };
  } catch {
    return { heldReason: "not readable" };
  } finally {
    await handle.close();
  }
}

async function machineArtifactMoves(
  root: string,
): Promise<{ moves: RepositoryLayoutMachineMove[]; held: RepositoryLayoutHeldRegistryItem[] }> {
  const registries = [
    {
      directory: ".lervo/knowledge/bundles",
      extension: "yaml" as const,
      registry: "bundles" as const,
      maximumBytes: 1024 * 1024,
    },
    {
      directory: ".lervo/knowledge/concepts",
      extension: "yaml" as const,
      registry: "concepts" as const,
      maximumBytes: KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
    },
    {
      directory: ".lervo/knowledge/claims",
      extension: "yaml" as const,
      registry: "claims" as const,
      maximumBytes: 1024 * 1024,
    },
    {
      directory: ".lervo/knowledge/relations",
      extension: "yaml" as const,
      registry: "relations" as const,
      maximumBytes: 1024 * 1024,
    },
    {
      directory: ".lervo/knowledge/source-lineage",
      extension: "yaml" as const,
      registry: "source_lineage" as const,
      maximumBytes: 1024 * 1024,
    },
    {
      directory: ".lervo/knowledge/instruction-bridges",
      extension: "yaml" as const,
      registry: "instruction_bridges" as const,
      maximumBytes: 1024 * 1024,
    },
    {
      directory: ".lervo/knowledge/document-normalizations",
      extension: "yaml" as const,
      registry: "document_normalizations" as const,
      maximumBytes: 1024 * 1024,
    },
    {
      directory: ".lervo/generated/semantic-manifests",
      extension: "json" as const,
      registry: "semantic_manifests" as const,
      maximumBytes: 16 * 1024 * 1024,
    },
    {
      directory: ".lervo/state/knowledge/candidates",
      extension: "json" as const,
      registry: "candidates" as const,
      maximumBytes: 32 * 1024 * 1024,
    },
  ];
  const moves: RepositoryLayoutMachineMove[] = [];
  const held: RepositoryLayoutHeldRegistryItem[] = [];
  for (const item of registries) {
    const inventory = await inventoryKnowledgeArtifactPaths({
      root,
      directory: item.directory,
      extension: item.extension,
      maximumFiles: 20_000,
    });
    // A held entry is a link, a special file, or a misplaced file: it moves nowhere, by name.
    for (const entry of inventory.held)
      held.push({
        registry: item.registry,
        path: entry.path,
        reason: entry.reason,
        holds: "machine_move",
      });
    for (const fromPath of inventory.paths.filter(
      (path) => !path.slice(item.directory.length + 1).includes("/"),
    )) {
      const name = fromPath.split("/").at(-1)!;
      const id = name.slice(0, -(item.extension.length + 1));
      let toPath: string;
      try {
        toPath = shardedKnowledgeArtifactPath(item.directory, id, item.extension);
      } catch {
        held.push({
          registry: item.registry,
          path: fromPath,
          reason: "not a valid artifact ID",
          holds: "machine_move",
        });
        continue;
      }
      const file = await safeRegistryBytes(resolve(root, fromPath), item.maximumBytes);
      if ("heldReason" in file)
        held.push({
          registry: item.registry,
          path: fromPath,
          reason: file.heldReason,
          holds: "machine_move",
        });
      else
        moves.push({
          fromPath,
          toPath,
          contentHash: sha256(file.bytes),
          byteCount: file.bytes.byteLength,
          registry: item.registry,
        });
    }
  }
  return {
    moves: moves.sort((left, right) => inOneOrder(left.fromPath, right.fromPath)),
    held: held.sort((left, right) => inOneOrder(left.path, right.path)),
  };
}

/**
 * Upgrades each legacy normalization record to reviewed byte ownership. A record that cannot be
 * read safely holds only its own upgrade, by name.
 */
export async function normalizationOwnershipUpgradeOperations(root: string): Promise<{
  operations: KnowledgeFileOperation[];
  held: RepositoryLayoutHeldRegistryItem[];
}> {
  const operations: KnowledgeFileOperation[] = [];
  const directory = ".lervo/knowledge/document-normalizations";
  const inventory = await inventoryKnowledgeArtifactPaths({
    root,
    directory,
    extension: "yaml",
    maximumFiles: 20_000,
  });
  const held: RepositoryLayoutHeldRegistryItem[] = inventory.held.map((entry) => ({
    registry: "document_normalizations",
    path: entry.path,
    reason: entry.reason,
    holds: "ownership_upgrade",
  }));
  for (const path of inventory.paths) {
    const file = await safeRegistryBytes(resolve(root, path), 1024 * 1024);
    if ("heldReason" in file) {
      held.push({
        registry: "document_normalizations",
        path,
        reason: file.heldReason,
        holds: "ownership_upgrade",
      });
      continue;
    }
    const source = file.bytes.toString("utf8");
    let value: Record<string, unknown> | null;
    try {
      value = legacyNormalizationRecord(source);
    } catch {
      held.push({
        registry: "document_normalizations",
        path,
        reason: "not a YAML mapping",
        holds: "ownership_upgrade",
      });
      continue;
    }
    if (value === null) continue;
    const content = stringify(
      {
        ...value,
        schemaVersion: 2,
        byteOwnership: { owner: "reviewer", rewritePolicy: "reviewed_exact" },
      },
      { lineWidth: 0, sortMapEntries: true },
    );
    operations.push({
      path,
      action: "update",
      ownership: "lervo_generated",
      mediaType: "application/yaml",
      content,
      expectedCurrentHash: sha256(source),
      desiredHash: sha256(content),
      reason: "upgrade_document_rewrite_ownership",
    });
  }
  return { operations, held };
}

/**
 * Moves flat legacy registry artifacts into their sharded paths, except paths the structural
 * plan already writes, and blocks each move whose destination already exists. A file that cannot
 * be read safely holds only its own move.
 */
export async function planRepositoryLayoutMachineMoves(
  root: string,
  structuralPaths: ReadonlySet<string>,
): Promise<{
  machineMoves: RepositoryLayoutMachineMove[];
  machineMoveOperations: DurableKnowledgeMoveOperation[];
  blockers: RepositoryLayoutMigrationPlan["blockers"];
  held: RepositoryLayoutHeldRegistryItem[];
}> {
  const inventory = await machineArtifactMoves(root);
  const machineMoves = inventory.moves.filter(
    (move) => !structuralPaths.has(move.fromPath) && !structuralPaths.has(move.toPath),
  );
  const blockers: RepositoryLayoutMigrationPlan["blockers"] = [];
  for (const move of machineMoves) {
    if (await repositoryPathExists(resolve(root, move.toPath)))
      blockers.push({ code: "destination_exists", pathDigest: sha256(move.toPath) });
  }
  const machineMoveOperations: DurableKnowledgeMoveOperation[] = machineMoves.map((move) => ({
    path: move.fromPath,
    destinationPath: move.toPath,
    action: "move",
    expectedCurrentHash: move.contentHash,
  }));
  return { machineMoves, machineMoveOperations, blockers, held: inventory.held };
}
