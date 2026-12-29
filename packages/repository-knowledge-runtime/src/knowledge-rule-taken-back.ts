// The rules the owner took back after their present text was stated (rule lifecycle, "The rule
// review"): the owner's word stands, so the review leaves them alone. The store says it only in its
// events, so what they said is kept on this host with how far they were read, and each look reads
// only the events after that.
import { lervoRelativePaths } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { KnowledgeStoreLedger } from "@lervo/repository-knowledge";

import {
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const STATE_ROOT = lervoRelativePaths.knowledgeState;
const STATE_FILE = "rule-taken-back.json";
const SCHEMA_VERSION = 1;
const STATE_CHANGED = "knowledge.rule.state_changed";
const RESTORED = "restored";
const PAGE = 500;

interface TakenBackRecord {
  /** The last event read. */
  afterSeq: number;
  /** The newest version that restored each rule. */
  restored: Record<string, number>;
}

/** The kept record; one that does not read, or is ahead of this store, starts over. */
async function readRecord(root: string, latestSeq: number): Promise<TakenBackRecord> {
  const value = (await readPrivate(root, STATE_ROOT, STATE_FILE, MAXIMUM_PER_ITEM_RECORD_BYTES)) as
    (Partial<TakenBackRecord> & { schemaVersion?: unknown }) | null;
  if (
    value?.schemaVersion !== SCHEMA_VERSION ||
    typeof value.afterSeq !== "number" ||
    value.afterSeq > latestSeq ||
    typeof value.restored !== "object"
  )
    return { afterSeq: 0, restored: {} };
  return { afterSeq: value.afterSeq, restored: { ...value.restored } };
}

export async function knowledgeRulesTakenBack(
  root: string,
  storage: KnowledgeStoreStorage,
  ledger: Pick<KnowledgeStoreLedger, "history">,
): Promise<Set<string>> {
  const record = await readRecord(root, storage.events.latest()?.seq ?? 0);
  const readUpTo = record.afterSeq;
  for (;;) {
    const { afterSeq } = record;
    const page = storage.events.list({ afterSeq, limit: PAGE, types: [STATE_CHANGED] });
    for (const { payload } of page) {
      const { ruleId, version, reason } = payload as Partial<Record<string, unknown>>;
      if (reason === RESTORED && typeof ruleId === "string" && typeof version === "number")
        record.restored[ruleId] = version;
    }
    record.afterSeq = page.at(-1)?.seq ?? afterSeq;
    if (page.length < PAGE) break;
  }
  if (record.afterSeq !== readUpTo)
    await writePrivate(
      root,
      STATE_ROOT,
      STATE_FILE,
      { schemaVersion: SCHEMA_VERSION, ...record },
      MAXIMUM_PER_ITEM_RECORD_BYTES,
    );
  const statedIn = (ruleId: string) => ledger.history.get(ruleId)?.at(-1)?.version ?? 0;
  return new Set(
    Object.entries(record.restored).flatMap(([ruleId, version]) =>
      version > statedIn(ruleId) ? [ruleId] : [],
    ),
  );
}
