import { lstat, open, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";

import { allInOrder } from "./all-in-order.js";
import { listKnowledgeArtifactPaths } from "./artifact-paths.js";
import { LOOK } from "./generated-header-file.js";
import { sha256 } from "./integrity.js";
import { serializableScan } from "./scanner.js";
import type {
  KnowledgeFileOperation,
  KnowledgeImpactReport,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

export interface KnowledgeProjectionOutput {
  path: string;
  mediaType: "application/json";
  content: string;
  contentHash: string;
}

function compactJson(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/** The projection of each scan already written: every plan over one scan writes the same one. */
const writtenUnits = new WeakMap<RepositoryKnowledgeScan<RepositorySourceUnitIdentity>, object>();

function sourceUnitProjection(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>): object {
  const written = writtenUnits.get(scan);
  if (written !== undefined) return written;
  const projection = projectSourceUnits(scan);
  writtenUnits.set(scan, projection);
  return projection;
}

function projectSourceUnits(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>): object {
  const kinds: Record<string, number> = {};
  for (const unit of scan.units) kinds[unit.unitKind] = (kinds[unit.unitKind] ?? 0) + 1;
  return {
    schemaVersion: 2,
    snapshotId: scan.snapshotId,
    unitCount: scan.units.length,
    sourceCount: scan.sources.length,
    kinds,
    bindingDigest: sha256(
      // Canonical JSON as written: each binding names its keys in the canonical order.
      JSON.stringify(
        scan.units.map(({ sourceId, unitId, unitVersionId }) => ({
          sourceId,
          unitId,
          unitVersionId,
        })),
      ),
    ),
  };
}

export function currentKnowledgeProjectionOutputs(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  impact: KnowledgeImpactReport,
): KnowledgeProjectionOutput[] {
  const values = [
    {
      path: lervoRelativePaths.knowledgeInventory,
      value: serializableScan({ ...scan, units: [] }),
    },
    { path: lervoRelativePaths.knowledgeSourceUnits, value: sourceUnitProjection(scan) },
    { path: lervoRelativePaths.knowledgeImpacts, value: impact },
  ];
  return values.map(({ path, value }) => {
    const content = compactJson(value);
    return { path, mediaType: "application/json", content, contentHash: sha256(content) };
  });
}

/** Room for the fields that stand before the inventory's list of sources. */
const INVENTORY_HEAD_BYTES = 4_096;
const INVENTORY_CONTENT_SNAPSHOT = /^\{[^{}[\]]*"contentSnapshotId":"([^"]+)"/u;

/**
 * Whether the inventory on disk is surely not the one a plan over this content would write: there
 * is none, or it names another content snapshot. Only its first bytes are read, for the rest lists
 * every source. False also says that those bytes do not tell.
 */
export async function inventorySurelyOutdated(
  root: string,
  contentSnapshotId: string,
): Promise<boolean> {
  let handle;
  try {
    handle = await open(resolve(root, lervoRelativePaths.knowledgeInventory), LOOK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  try {
    if (!(await handle.stat()).isFile()) return false;
    const head = Buffer.alloc(INVENTORY_HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
    const named = INVENTORY_CONTENT_SNAPSHOT.exec(head.toString("utf8", 0, bytesRead))?.[1];
    return named !== undefined && named !== contentSnapshotId;
  } finally {
    await handle.close();
  }
}

async function deleteOperation(root: string, path: string): Promise<KnowledgeFileOperation> {
  const absolute = resolve(root, path);
  const stats = await lstat(absolute);
  if (!stats.isFile() || stats.isSymbolicLink())
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Derived state is not a safe regular file: ${path}`,
    );
  const currentHash = sha256(await readFile(absolute));
  return {
    path,
    action: "delete",
    ownership: "lervo_generated",
    mediaType: "application/json",
    expectedCurrentHash: currentHash,
    desiredHash: sha256("lervo:absent\n"),
    replacesLervoBytes: true,
    reason: "superseded_unbounded_derived_state",
  };
}

export async function legacyKnowledgeProjectionDeleteOperations(
  root: string,
): Promise<KnowledgeFileOperation[]> {
  const directories = [
    ".lervo/state/knowledge/inventory",
    ".lervo/state/knowledge/source-units",
    ".lervo/state/knowledge/impacts",
  ];
  const paths = (
    await allInOrder(
      directories.map((directory) =>
        listKnowledgeArtifactPaths({ root, directory, extension: "json", maximumFiles: 20_000 }),
      ),
    )
  ).flat();
  return allInOrder(paths.map((path) => deleteOperation(root, path)));
}
