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

export interface UntrackedLervoRecords {
  /** The records to plan, in path order. */
  records: UntrackedLervoRecord[];
  /** Lervo's own records a shallow clone cannot say the base branch never deleted. */
  historyUnknown: ReadonlySet<string>;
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
 * Splits the untracked records Lervo wrote into those to plan and those to hold. A path the base branch or a publication pull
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
}): Promise<UntrackedLervoRecords> {
  const root = input.repositoryRoot;
  const candidates = (await untrackedKnowledgePaths(root)).flatMap((path) => {
    const decision = knowledgeStoreMigrationDecision(path);
    return decision?.decision === "moves" &&
      knowledgeRecordKindHasAuthorship(decision.kind) &&
      !input.decided.has(path)
      ? [{ path, kind: decision.kind }]
      : [];
  });
  if (candidates.length === 0) return { records: [], historyUnknown: new Set() };
  const deleted = await knowledgeDeletedOnBase(root, input.baseRevision);
  const records: UntrackedLervoRecord[] = [];
  for (const { path, kind } of candidates.sort((left, right) =>
    left.path < right.path ? -1 : 1,
  )) {
    const bytes = deleted.paths.has(path) ? null : await regularFileBytes(join(root, path));
    if (bytes !== null && lervoWroteKnowledgeRecord(kind, { path, bytes }, input))
      records.push({ path, kind, bytes });
  }
  if (!deleted.complete)
    return { records: [], historyUnknown: new Set(records.map((record) => record.path)) };
  const lineage = records.filter((record) => record.kind === "citation");
  const agrees =
    lineage.length === 0 ||
    lineageRecordsAgree([...(await input.plannedLineage()), ...lineage], input);
  return {
    records: agrees ? records : records.filter((record) => record.kind !== "citation"),
    historyUnknown: new Set(),
  };
}
