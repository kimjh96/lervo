// Where the rule review keeps its record (`knowledge-rule-review-record.ts`): one host-private file,
// changed only under its lock.
import { lervoRelativePaths } from "@lervo/project";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import type { KnowledgeRuleReviewState } from "./knowledge-rule-review-record.js";

const STATE_ROOT = lervoRelativePaths.knowledgeState;
const STATE_FILE = "rule-review.json";
const LOCK_PATH = `${STATE_ROOT}/${STATE_FILE}.lock`;
const SCHEMA_VERSION = 1;

const EMPTY: KnowledgeRuleReviewState = { survey: null, overlaps: [], endings: [] };

/** The record; a missing or older one reads as empty, which only costs provider calls. */
export async function readKnowledgeRuleReviewState(
  root: string,
): Promise<KnowledgeRuleReviewState> {
  const value = (await readPrivate(root, STATE_ROOT, STATE_FILE, MAXIMUM_PER_ITEM_RECORD_BYTES)) as
    (Partial<KnowledgeRuleReviewState> & { schemaVersion?: unknown }) | null;
  if (
    value?.schemaVersion !== SCHEMA_VERSION ||
    !Array.isArray(value.overlaps) ||
    !Array.isArray(value.endings)
  )
    return EMPTY;
  return { survey: value.survey ?? null, overlaps: value.overlaps, endings: value.endings };
}

/** Changes the record under its lock, onto what it holds now. */
export async function updateKnowledgeRuleReviewState(
  root: string,
  change: (latest: KnowledgeRuleReviewState) => KnowledgeRuleReviewState,
): Promise<void> {
  await withSqliteFileLock(resolve(root, LOCK_PATH), async () => {
    const next = change(await readKnowledgeRuleReviewState(root));
    await writePrivate(
      root,
      STATE_ROOT,
      STATE_FILE,
      { schemaVersion: SCHEMA_VERSION, ...next },
      MAXIMUM_PER_ITEM_RECORD_BYTES,
    );
  });
}
