// When this host last derived each owner rule's enforcement profile and got none (ADR-0743, "Rules
// with no profile are placed by the resident"). A derivation that ends with no profile publishes
// no version, so the store cannot say it ran; this host-private record does, and keeps a rule whose
// answers keep failing from spending two provider calls every cycle. It also holds a proposal
// whose check was held back, so the proposal's call is not spent again, and when a rule's call was
// last held back, so a rule whose calls keep waiting goes behind the others instead of before them.
import { lervoRelativePaths } from "@lervo/project";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const STATE_ROOT = lervoRelativePaths.knowledgeState;
const STATE_FILE = "rule-enforcement-attempts.json";
const LOCK_PATH = `${STATE_ROOT}/${STATE_FILE}.lock`;
const HASH = /^sha256:[a-f0-9]{64}$/u;

/** A derivation of the rule text that ran and placed no profile. */
export interface KnowledgeRuleEnforcementAttempt {
  contentHash: string;
  at: string;
}

/** A proposal whose check was held back; it holds only for the text it was made on. */
export interface KnowledgeRuleEnforcementHeld {
  contentHash: string;
  value: unknown;
  at: string;
}

/** When a call of this text was last held back before it ran; it holds only for that text. */
export interface KnowledgeRuleEnforcementWaited {
  contentHash: string;
  at: string;
}

export interface KnowledgeRuleEnforcementState {
  attempts: Record<string, KnowledgeRuleEnforcementAttempt>;
  held: Record<string, KnowledgeRuleEnforcementHeld>;
  waited: Record<string, KnowledgeRuleEnforcementWaited>;
}

const dated = (value: { contentHash?: unknown; at?: unknown } | undefined) =>
  typeof value?.contentHash === "string" &&
  HASH.test(value.contentHash) &&
  typeof value.at === "string" &&
  Number.isFinite(Date.parse(value.at));

function entries<T>(record: unknown, keep: (item: Partial<T>) => boolean): Record<string, T> {
  if (typeof record !== "object" || record === null) return {};
  return Object.fromEntries(
    Object.entries(record as Record<string, Partial<T>>).filter(([, item]) => keep(item)),
  ) as Record<string, T>;
}

/** The record; a missing or unreadable one reads as empty, which only costs a provider call. */
export async function readKnowledgeRuleEnforcementState(
  root: string,
): Promise<KnowledgeRuleEnforcementState> {
  const value = (await readPrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  )) as {
    schemaVersion?: unknown;
    attempts?: unknown;
    held?: unknown;
    waited?: unknown;
  } | null;
  if (value?.schemaVersion !== 1) return { attempts: {}, held: {}, waited: {} };
  return {
    attempts: entries<KnowledgeRuleEnforcementAttempt>(value.attempts, dated),
    held: entries<KnowledgeRuleEnforcementHeld>(
      value.held,
      (item) => dated(item) && item.value !== undefined,
    ),
    // A record written before this field reads as no rule held back, which only costs one turn.
    waited: entries<KnowledgeRuleEnforcementWaited>(value.waited, dated),
  };
}

/**
 * Sets one rule's entries, under the record's lock and onto what it holds now: `undefined` removes
 * an entry. Entries for rules the store no longer holds are dropped, so the record never outgrows
 * the rules.
 */
export async function writeKnowledgeRuleEnforcementEntry(
  root: string,
  ruleId: string,
  entry: {
    attempt: KnowledgeRuleEnforcementAttempt | undefined;
    held: KnowledgeRuleEnforcementHeld | undefined;
    waited: KnowledgeRuleEnforcementWaited | undefined;
  },
  ruleIds: ReadonlySet<string>,
): Promise<void> {
  await withSqliteFileLock(resolve(root, LOCK_PATH), async () => {
    const latest = await readKnowledgeRuleEnforcementState(root);
    const set = <T>(record: Record<string, T>, value: T | undefined) => {
      if (value === undefined) delete record[ruleId];
      else record[ruleId] = value;
    };
    set(latest.attempts, entry.attempt);
    set(latest.held, entry.held);
    set(latest.waited, entry.waited);
    const current = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).filter(([id]) => ruleIds.has(id)));
    await writePrivate(
      root,
      STATE_ROOT,
      STATE_FILE,
      {
        schemaVersion: 1,
        attempts: current(latest.attempts),
        held: current(latest.held),
        waited: current(latest.waited),
      },
      MAXIMUM_PER_ITEM_RECORD_BYTES,
    );
  });
}
