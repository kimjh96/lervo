// The records Lervo wrote in a checkout and nobody committed (ADR-0935, decision 5). Nobody else
// wrote them, so the move takes them from the folder instead of waiting for a commit. Anything
// Lervo cannot prove its own stays out of the plan, and the checkout check then holds the move.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  knowledgeRecordKindHasAuthorship,
  knowledgeStoreMigrationDecision,
  lervoWroteKnowledgeRecord,
  lineageRecordsAgree,
  type KnowledgeItemKind,
  type KnowledgeRecordFile,
} from "@lervo/repository-knowledge";

import {
  knowledgeDeletedOnBase,
  untrackedKnowledgePaths,
} from "./knowledge-store-migration-checkout.js";

export interface UntrackedLervoRecord extends KnowledgeRecordFile {
  kind: KnowledgeItemKind;
}

async function regularFileBytes(path: string): Promise<Uint8Array | null> {
  try {
    return (await lstat(path)).isFile() ? new Uint8Array(await readFile(path)) : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The untracked records to plan, in path order. A path the base branch or a publication pull
 * request holds or removes is not one, and neither is one the base branch once deleted: a leftover
 * copy must not bring that record back. Lineage records come together or not at all, because one
 * that contradicts the planned lineage makes the whole registry unreadable.
 */
export async function untrackedLervoRecords(input: {
  repositoryRoot: string;
  projectId: string;
  baseRevision: string;
  /** Paths the plan already decided: moved from another source, or removed by a pull request. */
  decided: ReadonlySet<string>;
  plannedLineage: () => Promise<readonly KnowledgeRecordFile[]>;
}): Promise<UntrackedLervoRecord[]> {
  const root = input.repositoryRoot;
  const candidates = (await untrackedKnowledgePaths(root)).flatMap((path) => {
    const decision = knowledgeStoreMigrationDecision(path);
    return decision?.decision === "moves" &&
      knowledgeRecordKindHasAuthorship(decision.kind) &&
      !input.decided.has(path)
      ? [{ path, kind: decision.kind }]
      : [];
  });
  if (candidates.length === 0) return [];
  const deleted = await knowledgeDeletedOnBase(root, input.baseRevision);
  const records: UntrackedLervoRecord[] = [];
  for (const { path, kind } of candidates.sort((left, right) =>
    left.path < right.path ? -1 : 1,
  )) {
    const bytes = deleted.has(path) ? null : await regularFileBytes(join(root, path));
    if (bytes !== null && lervoWroteKnowledgeRecord(kind, { path, bytes }, input))
      records.push({ path, kind, bytes });
  }
  const lineage = records.filter((record) => record.kind === "citation");
  if (
    lineage.length === 0 ||
    lineageRecordsAgree([...(await input.plannedLineage()), ...lineage], input)
  )
    return records;
  return records.filter((record) => record.kind !== "citation");
}
