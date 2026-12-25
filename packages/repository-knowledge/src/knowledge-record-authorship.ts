// Which records under a moved root are exactly what Lervo wrote (ADR-0935). Lervo derives a
// record's ID from what it records and writes it in one YAML form, so a record that keeps both was
// not edited by hand. A value the ID does not cover, changed without changing the form, still
// passes; the move keeps those bytes as they are.
import { parse, stringify, type SchemaOptions, type ToStringOptions } from "yaml";

import {
  validDocumentNormalizationRecord,
  type DocumentNormalizationRecord,
} from "./document-normalization.js";
import { stableId } from "./integrity.js";
import type { KnowledgeItemKind } from "./knowledge-store-ledger.js";
import { assertDocumentLineagesAgree, validDocumentLineageRecord } from "./source-lineage.js";

export interface KnowledgeRecordFile {
  path: string;
  bytes: Uint8Array;
}

interface RecordScope {
  repositoryRoot: string;
  projectId: string;
}

/** The YAML forms Lervo writes its records in; an edit that breaks both was not Lervo's. */
const WRITTEN_FORMS: readonly (SchemaOptions & ToStringOptions)[] = [
  { sortMapEntries: true },
  { lineWidth: 0, sortMapEntries: true },
];

const NORMALIZATION_FIELDS: ReadonlySet<string> = new Set<keyof DocumentNormalizationRecord>([
  "schemaVersion",
  "recordId",
  "candidateId",
  "operationId",
  "sourcePath",
  "sourceContentHash",
  "outputLanguage",
  "formatVersion",
  "profile",
  "compiler",
  "sourceUnitVersionIds",
  "resourceBindings",
  "outputs",
  "byteOwnership",
]);

/** The record's value, or `undefined` when its bytes are not in a form Lervo writes. */
function writtenValue(bytes: Uint8Array): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value: unknown = parse(text);
    return WRITTEN_FORMS.some((form) => stringify(value, form) === text) ? value : undefined;
  } catch {
    return undefined;
  }
}

function writtenNormalization(value: unknown, path: string): boolean {
  const language = (value as { outputLanguage?: unknown } | null | undefined)?.outputLanguage;
  return (
    typeof language === "string" &&
    validDocumentNormalizationRecord(value, path, language) &&
    Object.keys(value).every((field) => NORMALIZATION_FIELDS.has(field)) &&
    value.recordId ===
      stableId("knormdoc", { candidateId: value.candidateId, operationId: value.operationId })
  );
}

/** How Lervo proves a record of each kind its own. A kind without a proof is never Lervo's here. */
const AUTHORSHIP: Partial<
  Record<KnowledgeItemKind, (value: unknown, path: string, scope: RecordScope) => boolean>
> = {
  normalization_result: writtenNormalization,
  citation: (value, path, scope) =>
    validDocumentLineageRecord(value, path, scope.projectId, scope.repositoryRoot),
};

/** Whether Lervo can prove records of `kind` its own at all. */
export function knowledgeRecordKindHasAuthorship(kind: KnowledgeItemKind): boolean {
  return AUTHORSHIP[kind] !== undefined;
}

/** Whether these are the bytes Lervo itself writes for a record of `kind` at this path. */
export function lervoWroteKnowledgeRecord(
  kind: KnowledgeItemKind,
  file: KnowledgeRecordFile,
  scope: RecordScope,
): boolean {
  const proves = AUTHORSHIP[kind];
  if (proves === undefined) return false;
  const value = writtenValue(file.bytes);
  return value !== undefined && proves(value, file.path, scope);
}

/** Whether the lineage records can stand together: no document moved twice, and no broken chain. */
export function lineageRecordsAgree(
  files: readonly KnowledgeRecordFile[],
  scope: RecordScope,
): boolean {
  try {
    assertDocumentLineagesAgree(files, scope);
    return true;
  } catch {
    return false;
  }
}
