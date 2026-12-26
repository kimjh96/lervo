// Keeps who said each sentence of an owner rule. The owner's sentences behind a rule stay on this
// Mac while the rule lives, in a private, Git-ignored file; events, rule files, and exports never
// carry them. A rule with no such file has no confirmed source on this Mac.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { generatedRulePath } from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PRIVATE_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import {
  fitsPrivateRecord,
  withinRecordBound,
  withRuleCheck,
  type RuleSourceCheck,
} from "./instruction-capture-rule-check.js";
import {
  correctedRuleSourceOf,
  newestSaidAt,
  ruleSourceOf,
  type CorrectedRuleSourceRecord,
  type RuleSource,
  type RuleSourceCitedSection,
  type RuleSourceMessage,
  type RuleSourceRecord,
} from "./instruction-capture-rule-source-record.js";

export { newestSaidAt };
export type {
  RuleSentenceLabel,
  RuleSource,
  RuleSourceCitedSection,
  RuleSourceMessage,
  RuleSourceTurn,
} from "./instruction-capture-rule-source-record.js";

// One file per rule, so they are as many as the rules, which the rule folder bounds. Each holds at
// most eight quotes or the owner's messages, which capture bounds.
export const RULE_SOURCE_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/rule-sources`;
// One lock for every source: a writer holds it only to read one small file and write it back.
const RULE_SOURCE_LOCK_PATH = `${INSTRUCTION_CAPTURE_ROOT}/rule-sources.lock`;
const RULE_ID = /^rule_[a-f0-9]{24}$/u;
const RULE_SOURCE_FILE = /^(rule_[a-f0-9]{24})\.json$/u;
/** The check's reason when a rule contradicts one the owner stated after its words. */
export const LATER_WORDS_CONFLICT = "later_owner_words_conflict";

function withSourceLock<T>(root: string, update: () => Promise<T>): Promise<T> {
  return withSqliteFileLock(resolve(root, RULE_SOURCE_LOCK_PATH), update);
}

/**
 * The only way a source is written. `change` gets the source as it is now, null when there is none,
 * and gives the one to keep, or null to write nothing. Intakes, the resident, and background capture
 * run in different processes, so the read and the write are one step under one lock: a change made
 * from an older read would put back what another writer replaced. It must not call another writer.
 *
 * A source past the read bound is moved aside and reads as none, so the next statement of the rule
 * would start without the owner's words. So a change that does not fit beside them is not made, and
 * the source stays.
 */
export async function updateRuleSource(
  root: string,
  ruleId: string,
  change: (current: RuleSource | null) => RuleSource | null,
): Promise<void> {
  if (!RULE_ID.test(ruleId)) return;
  await withSourceLock(root, async () => {
    const current = await readRuleSource(root, ruleId);
    const changed = change(current);
    if (changed === null) return;
    const next = withinRecordBound(changed);
    if (current !== null && !fitsPrivateRecord(next)) return;
    await writePrivate(root, RULE_SOURCE_ROOT, `${ruleId}.json`, next);
  });
}

/** The source with only how the check judged the rule: it already holds these words, or newer ones. */
export function withCheckAlone(source: RuleSource, check: RuleSourceCheck): RuleSource {
  return { ...source, checks: withRuleCheck(source.checks, check) };
}

/**
 * Keeps the source of a rule whose text was just stored. The rule can come in force and be stated
 * again before this runs. The rule ID names the text, so a source already here is one of the same
 * text: words said later stay the newest, and a check of the same words stays beside this one. Words
 * of no known time are not known to be later, so they replace none whose time is known.
 */
function keepRegistered(root: string, record: RuleSource, check: RuleSourceCheck): Promise<void> {
  return updateRuleSource(root, record.ruleId, (current) => {
    const known = current === null ? null : newestSaidAt(current.messages);
    const said = newestSaidAt(record.messages);
    if (current === null) return record;
    if (known === said) return { ...record, checks: withRuleCheck(current.checks, check) };
    if (known === null || (said !== null && known < said)) return record;
    const sections = current.citedSections ?? record.citedSections;
    return withCheckAlone(
      { ...current, ...(sections === undefined ? {} : { citedSections: sections }) },
      check,
    );
  });
}

/** Keeps who said each sentence of a rule whose text was just stored. */
export async function recordRuleSource(root: string, input: RuleSourceRecord): Promise<void> {
  if (input.turns.length > 0) await keepRegistered(root, ruleSourceOf(input), input.check);
}

/** Keeps the source of a rule that corrects another, whose text was just stored. */
export async function recordCorrectedRuleSource(
  root: string,
  input: CorrectedRuleSourceRecord,
): Promise<void> {
  await keepRegistered(root, correctedRuleSourceOf(input), input.check);
}

function valid(value: unknown): value is RuleSource {
  const record = value as Partial<RuleSource> | null;
  return (
    record !== null &&
    typeof record === "object" &&
    record.schemaVersion === 1 &&
    typeof record.ruleId === "string" &&
    typeof record.recordedAt === "string" &&
    Array.isArray(record.messages) &&
    Array.isArray(record.sentences) &&
    Array.isArray(record.ownerWords) &&
    (record.citedSections === undefined || Array.isArray(record.citedSections)) &&
    (record.checks === undefined || Array.isArray(record.checks))
  );
}

/** ADR-0809: writes a judged rule's cited sections back, as the re-judgment settled them. */
export async function writeRuleSourceCitations(
  root: string,
  source: RuleSource,
  citedSections: readonly RuleSourceCitedSection[],
  judgment: {
    /** Set when this judgment failed; any other write clears it. */
    failedAt?: string | undefined;
    /** ADR-0959: what the check answered, when it did. */
    check?: RuleSourceCheck;
  } = {},
): Promise<void> {
  await updateRuleSource(root, source.ruleId, (current) => {
    // The rule was retired while its sections were judged, and its source is not kept again.
    if (current === null) return null;
    // The owner can state the rule again while its sections are judged; those words stay.
    const { citedJudgmentFailedAt: _failed, ...kept } = current;
    return {
      ...kept,
      citedSections: [...citedSections],
      ...(judgment.failedAt === undefined ? {} : { citedJudgmentFailedAt: judgment.failedAt }),
      ...(judgment.check === undefined
        ? {}
        : { checks: withRuleCheck(kept.checks, judgment.check) }),
    };
  });
}

/** The rules this Mac keeps a source for, by ID in a stable order. */
async function sourcedRuleIds(root: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(resolve(root, RULE_SOURCE_ROOT));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.sort().flatMap((name) => RULE_SOURCE_FILE.exec(name)?.[1] ?? []);
}

/** A rule source that is there and did not read, with the code its read failed with. */
export interface UnreadRuleSource {
  readonly ruleId: string;
  readonly cause: string | null;
}

/**
 * ADR-0809: every rule this Mac keeps a source for that cites a canonical document section. A
 * source that does not read is named in `unread` and hides none of the others.
 */
export async function citingRuleSources(
  root: string,
): Promise<{ sources: RuleSource[]; unread: UnreadRuleSource[] }> {
  const sources: RuleSource[] = [];
  const unread: UnreadRuleSource[] = [];
  for (const ruleId of await sourcedRuleIds(root)) {
    try {
      const source = await readRuleSource(root, ruleId);
      if ((source?.citedSections?.length ?? 0) > 0) sources.push(source!);
    } catch (error) {
      unread.push({ ruleId, cause: (error as NodeJS.ErrnoException).code ?? null });
    }
  }
  return { sources, unread };
}

/**
 * Whether two records name one message of the owner's. The app numbers its messages; a message with
 * no number is the same only when it came the same way at the same known time.
 */
function sameMessage(left: RuleSourceMessage, right: RuleSourceMessage): boolean {
  return left.messageId !== null || right.messageId !== null
    ? left.messageId === right.messageId
    : left.via === right.via && left.saidAt !== null && left.saidAt === right.saidAt;
}

/**
 * ADR-0979: every rule this Mac keeps a source for that came from one of these messages. One that
 * does not read could be such a rule, so it fails the whole read.
 */
export async function ruleSourcesFrom(
  root: string,
  messages: readonly RuleSourceMessage[],
): Promise<RuleSource[]> {
  const sources: RuleSource[] = [];
  for (const ruleId of await sourcedRuleIds(root)) {
    const source = await readRuleSource(root, ruleId);
    if (source?.messages.some((kept) => messages.some((message) => sameMessage(kept, message))))
      sources.push(source);
  }
  return sources;
}

/**
 * What this Mac keeps of who said a rule; null when it keeps nothing. A source this version does
 * not know is moved aside whole, so the next write never replaces the owner's words in it.
 */
export async function readRuleSource(root: string, ruleId: string): Promise<RuleSource | null> {
  if (!RULE_ID.test(ruleId)) return null;
  const ofThisRule = (record: unknown) => valid(record) && record.ruleId === ruleId;
  return (await readPrivate(
    root,
    RULE_SOURCE_ROOT,
    `${ruleId}.json`,
    MAXIMUM_PRIVATE_RECORD_BYTES,
    ofThisRule,
  )) as RuleSource | null;
}

/** Forgets who said a rule once it is retired; Git history keeps the rule itself. */
export async function forgetRuleSource(root: string, ruleId: string): Promise<void> {
  if (!RULE_ID.test(ruleId)) return;
  await withSourceLock(root, () =>
    rm(resolve(root, RULE_SOURCE_ROOT, `${ruleId}.json`), { force: true }),
  );
}

/**
 * The rules among `replaces`, by path or ID, whose owner's words were said after `saidAt`. Later
 * words win by when the owner said them, not by when a rule was stored: a rule from older words
 * that waited in the queue never replaces one the owner stated since. A rule with no source on
 * this Mac cannot be compared, so it is not named.
 */
export async function rulesSaidLater(
  root: string,
  replaces: readonly string[],
  saidAt: string | null,
): Promise<string[]> {
  const later: string[] = [];
  for (const path of replaces) {
    const ruleId = /(rule_[a-f0-9]{24})(?:\.md)?$/u.exec(path)?.[1];
    if (ruleId === undefined) continue;
    const source = await readRuleSource(root, ruleId);
    const said = source === null ? null : newestSaidAt(source.messages);
    // Words of no known time never count as the latest, so every rule of a known time is later.
    if (said !== null && (saidAt === null || said > saidAt)) later.push(ruleId);
  }
  return later;
}

/**
 * The rules whose owner's words were said after `saidAt`, as paths in the rule folder: a rule from
 * older words must not contradict them. Only rules with a source on this Mac can be compared.
 */
export async function rulePathsSaidAfter(root: string, saidAt: string | null): Promise<string[]> {
  const later = await rulesSaidLater(root, await sourcedRuleIds(root), saidAt);
  return later.map(generatedRulePath);
}
