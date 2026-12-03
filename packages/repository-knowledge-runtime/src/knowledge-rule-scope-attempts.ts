// When this host last derived each rule's scope, and on which inputs (rule lifecycle, "Deriving
// scope"). A result that changes nothing publishes no version, so the profile cannot say when a
// retry ran; this host-private record does, and keeps retries from repeating every cycle.
import { resolve } from "node:path";

import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

const STATE_ROOT = ".lervo/state/knowledge";
const STATE_FILE = "rule-scope-attempts.json";
const HASH = /^sha256:[a-f0-9]{64}$/u;

export interface KnowledgeRuleScopeAttempt {
  /** The rule text the attempt derived. */
  contentHash: string;
  inputsDigest: string;
  at: string;
}

/** The attempts by rule; a missing or unreadable record reads as none, which only costs a call. */
export async function readKnowledgeRuleScopeAttempts(
  root: string,
): Promise<Record<string, KnowledgeRuleScopeAttempt>> {
  const value = (await readPrivate(resolve(root, STATE_ROOT, STATE_FILE))) as {
    schemaVersion?: unknown;
    attempts?: Record<string, Partial<KnowledgeRuleScopeAttempt>>;
  } | null;
  if (value?.schemaVersion !== 1 || typeof value.attempts !== "object" || value.attempts === null)
    return {};
  return Object.fromEntries(
    Object.entries(value.attempts).filter(
      (entry): entry is [string, KnowledgeRuleScopeAttempt] =>
        HASH.test(entry[1]?.contentHash ?? "") &&
        HASH.test(entry[1]?.inputsDigest ?? "") &&
        Number.isFinite(Date.parse(entry[1]?.at ?? "")),
    ),
  );
}

/** Keeps the attempts of rules the store still holds, so the record never outgrows the rules. */
export async function writeKnowledgeRuleScopeAttempts(
  root: string,
  attempts: Record<string, KnowledgeRuleScopeAttempt>,
  ruleIds: ReadonlySet<string>,
): Promise<void> {
  await writePrivate(root, STATE_ROOT, STATE_FILE, {
    schemaVersion: 1,
    attempts: Object.fromEntries(
      Object.entries(attempts).filter(([ruleId]) => ruleIds.has(ruleId)),
    ),
  });
}
