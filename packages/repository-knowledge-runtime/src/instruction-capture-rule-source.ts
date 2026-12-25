// Who said each sentence of an owner rule. Each sentence is labelled by where it is found: in a
// message the owner sent, in the agent reply the owner answered, or neither, when it is an agent's
// wording that the independent check agreed with. The owner's sentences behind a rule stay on this
// Mac while the rule lives, in a private, Git-ignored file; events, rule files, and exports never
// carry them. A rule with no such file has no confirmed source on this Mac.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ownerSaid,
  ownerSentences,
} from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import {
  fitsPrivateRecord,
  withinRecordBound,
  withRuleCheck,
  type RuleSourceCheck,
} from "./instruction-capture-rule-check.js";

// One file per rule, so they are as many as the rules, which the rule folder bounds. Each holds at
// most eight quotes or the owner's messages, which capture bounds.
const RULE_SOURCE_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/rule-sources`;
// One lock for every source: a writer holds it only to read one small file and write it back.
const RULE_SOURCE_LOCK_PATH = `${INSTRUCTION_CAPTURE_ROOT}/rule-sources.lock`;
const RULE_ID = /^rule_[a-f0-9]{24}$/u;
/** The check's reason when a rule contradicts one the owner stated after its words. */
export const LATER_WORDS_CONFLICT = "later_owner_words_conflict";

/**
 * `owner_words`: the sentence is in a message the owner sent in the app. `confirmed_at_terminal`:
 * it is in a request a person confirmed at a terminal, which may be text they pasted, so it is not
 * named the owner's words. `owner_saw_proposal`: it is in the agent reply the owner answered in the
 * app, so the owner saw it. `checked_wording`: none of these; an agent worded it, and the
 * independent check agreed that the owner's words say it.
 */
export type RuleSentenceLabel =
  "owner_words" | "confirmed_at_terminal" | "owner_saw_proposal" | "checked_wording";

/** A message of the owner's that a rule came from. */
export interface RuleSourceMessage {
  /** Sent in the app, or a request a person confirmed at a terminal. */
  via: "app" | "terminal";
  /** The app's number for it; null at a terminal, or when the message is no longer kept. */
  messageId: string | null;
  /** When the owner said it, as the core kept it; null when that is no longer known. */
  saidAt: string | null;
  /**
   * ADR-0938: set on the messages of the owner's newest statement of a rule that was already in
   * force. `beside`: the rule's text came from the earlier words alone. `within`: the text was
   * written again since, from these words too.
   */
  statedAgain?: "beside" | "within";
}

/** A message as a rule written from it keeps it. */
const writtenFrom = ({
  via,
  messageId,
  saidAt,
  statedAgain,
}: RuleSourceMessage): RuleSourceMessage => ({
  via,
  messageId,
  saidAt,
  ...(statedAgain === undefined ? {} : { statedAgain: "within" }),
});

/**
 * ADR-0809: a canonical document section the rule takes content from. The repository document is
 * canonical, so only its coordinates and the hash of the text the rule was last judged on are kept.
 */
export interface RuleSourceCitedSection {
  path: string;
  heading: string;
  /** sha256 of the section text the rule last agreed with. */
  contentHash: string;
  /**
   * Set when the section changed and the rule no longer agrees with the owner's words and the
   * sections together, or the section is gone: the text it was judged on (`null` when gone), when,
   * and the check's reasons. Cleared when a later judgment agrees.
   */
  diverged?: { contentHash: string | null; at: string; reasonIds: string[] };
}

export interface RuleSource {
  schemaVersion: 1;
  ruleId: string;
  recordedAt: string;
  messages: RuleSourceMessage[];
  sentences: { text: string; label: RuleSentenceLabel; message: number | null }[];
  /** The owner's words behind the rule, as quoted, or the message when none were quoted. */
  ownerWords: string[];
  /** ADR-0809: sections the owner's words point to; absent when the rule cites none. */
  citedSections?: RuleSourceCitedSection[];
  /**
   * When the last judgment of the changed sections gave no valid answer, so the rule waits before
   * it is asked again and other due rules get the cycle's calls. Cleared by a judgment.
   */
  citedJudgmentFailedAt?: string;
  /**
   * ADR-0959: how the check judged the rule, the newest of each occasion, oldest first. Absent from
   * a source kept before this was, so what was compared then is unknown.
   */
  checks?: RuleSourceCheck[];
}

/** A message of the owner's a rule was checked against, with the reply it answered. */
export interface RuleSourceTurn extends RuleSourceMessage {
  turn: string;
  precedingAgentTurn: string | null;
}

function label(
  sentence: string,
  turns: readonly RuleSourceTurn[],
): { label: RuleSentenceLabel; message: number | null } {
  const said = turns.findIndex((turn) => ownerSaid(turn.turn, sentence));
  if (said >= 0)
    return {
      label: turns[said]!.via === "terminal" ? "confirmed_at_terminal" : "owner_words",
      message: said,
    };
  const proposed = turns.findIndex(
    (turn) =>
      // In the app the owner sees the reply before answering it.
      turn.via === "app" &&
      turn.precedingAgentTurn !== null &&
      ownerSaid(turn.precedingAgentTurn, sentence),
  );
  if (proposed >= 0) return { label: "owner_saw_proposal", message: proposed };
  return { label: "checked_wording", message: null };
}

function withSourceLock<T>(root: string, update: () => Promise<T>): Promise<T> {
  return withSqliteFileLock(resolve(root, RULE_SOURCE_LOCK_PATH), update);
}

/**
 * The only way a source is written. `change` gets the source as it is now, null when there is none,
 * and gives the one to keep, or null to write nothing. Intakes, the resident, and background capture
 * run in different processes, so the read and the write are one step under one lock: a change made
 * from an older read would put back what another writer replaced. It must not call another writer.
 */
export async function updateRuleSource(
  root: string,
  ruleId: string,
  change: (current: RuleSource | null) => RuleSource | null,
): Promise<void> {
  if (!RULE_ID.test(ruleId)) return;
  await withSourceLock(root, async () => {
    const next = change(await readRuleSource(root, ruleId));
    if (next === null) return;
    // Bounded here, so a source with its checks always reads back.
    await writePrivate(root, RULE_SOURCE_ROOT, `${ruleId}.json`, withinRecordBound(next));
  });
}

/**
 * The source with only how the check judged the rule: it already holds these words, or newer ones. A
 * source whose words leave no room for a check stays as it is, because one past the bound reads as
 * no source at all.
 */
export function withCheckAlone(source: RuleSource, check: RuleSourceCheck): RuleSource | null {
  const judged = { ...source, checks: withRuleCheck(source.checks, check) };
  return fitsPrivateRecord(withinRecordBound(judged)) ? judged : null;
}

/**
 * Keeps the source of a rule whose text was just stored. The rule can come in force and be stated
 * again before this runs. The rule ID names the text, so a source already here is one of the same
 * text: words said later stay the newest, and a check of the same words stays beside this one.
 */
function keepRegistered(root: string, record: RuleSource, check: RuleSourceCheck): Promise<void> {
  return updateRuleSource(root, record.ruleId, (current) => {
    const known = current === null ? null : newestSaidAt(current.messages);
    const said = newestSaidAt(record.messages);
    if (current === null || known === null || said === null || known < said) return record;
    if (known === said) return { ...record, checks: withRuleCheck(current.checks, check) };
    const sections = current.citedSections ?? record.citedSections;
    return withCheckAlone(
      { ...current, ...(sections === undefined ? {} : { citedSections: sections }) },
      check,
    );
  });
}

/** The owner's words a rule was checked against, and how the check judged it. */
export interface RuleSourceRecord {
  ruleId: string;
  statement: string;
  exceptions: readonly string[];
  turns: readonly RuleSourceTurn[];
  /** The sentences an agent quoted from the owner; none when the rule came from a message. */
  quotes: readonly string[];
  /** ADR-0809: the canonical sections the rule was checked against. */
  citedSections?: ReadonlyArray<{ path: string; heading: string; contentHash: string }>;
  check: RuleSourceCheck;
  now: Date;
}

/** Each sentence of a rule's statement and exceptions, labelled by who said it. */
export function ruleSourceOf(input: RuleSourceRecord): RuleSource {
  const sentences = [input.statement, ...input.exceptions]
    .flatMap(ownerSentences)
    .map((text) => ({ text, ...label(text, input.turns) }));
  const words = input.quotes.length > 0 ? input.quotes : input.turns.map((turn) => turn.turn);
  return {
    schemaVersion: 1,
    ruleId: input.ruleId,
    recordedAt: input.now.toISOString(),
    messages: input.turns.map(writtenFrom),
    sentences,
    ownerWords: [...words],
    ...(input.citedSections === undefined || input.citedSections.length === 0
      ? {}
      : {
          citedSections: input.citedSections.map(({ path, heading, contentHash }) => ({
            path,
            heading,
            contentHash,
          })),
        }),
    checks: [input.check],
  };
}

/** Keeps who said each sentence of a rule whose text was just stored. */
export async function recordRuleSource(root: string, input: RuleSourceRecord): Promise<void> {
  if (input.turns.length > 0) await keepRegistered(root, ruleSourceOf(input), input.check);
}

/**
 * ADR-0938: the source of a rule that corrects another from the words kept beside it. The words and
 * the messages are the corrected rule's own, so nothing said is lost or takes a newer time. A
 * sentence that rule already had keeps who said it; a new one is the owner's only when it is in the
 * kept words, and names a message only when there is just one it can be from.
 */
export async function recordCorrectedRuleSource(
  root: string,
  input: {
    ruleId: string;
    statement: string;
    exceptions: readonly string[];
    corrected: RuleSource;
    citedSections: ReadonlyArray<{ path: string; heading: string; contentHash: string }>;
    check: RuleSourceCheck;
    now: Date;
  },
): Promise<void> {
  const { messages, sentences, ownerWords } = input.corrected;
  const known = new Map(sentences.map((sentence) => [sentence.text, sentence]));
  const ownerLabel: RuleSentenceLabel = messages.some((message) => message.via === "terminal")
    ? "confirmed_at_terminal"
    : "owner_words";
  const labelled = (text: string): RuleSource["sentences"][number] =>
    known.get(text) ??
    (ownerWords.some((words) => ownerSaid(words, text))
      ? { text, label: ownerLabel, message: messages.length === 1 ? 0 : null }
      : { text, label: "checked_wording", message: null });
  const record: RuleSource = {
    schemaVersion: 1,
    ruleId: input.ruleId,
    recordedAt: input.now.toISOString(),
    messages: messages.map(writtenFrom),
    sentences: [input.statement, ...input.exceptions].flatMap(ownerSentences).map(labelled),
    ownerWords: [...ownerWords],
    ...(input.citedSections.length === 0
      ? {}
      : {
          citedSections: input.citedSections.map(({ path, heading, contentHash }) => ({
            path,
            heading,
            contentHash,
          })),
        }),
    checks: [input.check],
  };
  await keepRegistered(root, record, input.check);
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

/** ADR-0809: every rule this Mac keeps a source for that cites a canonical document section. */
export async function citingRuleSources(root: string): Promise<RuleSource[]> {
  let names: string[];
  try {
    names = await readdir(resolve(root, RULE_SOURCE_ROOT));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const sources: RuleSource[] = [];
  for (const name of names.sort()) {
    const ruleId = /^(rule_[a-f0-9]{24})\.json$/u.exec(name)?.[1];
    if (ruleId === undefined) continue;
    const source = await readRuleSource(root, ruleId);
    if (source !== null && (source.citedSections?.length ?? 0) > 0) sources.push(source);
  }
  return sources;
}

/** What this Mac keeps of who said a rule; null when it keeps nothing. */
export async function readRuleSource(root: string, ruleId: string): Promise<RuleSource | null> {
  if (!RULE_ID.test(ruleId)) return null;
  const record = await readPrivate(resolve(root, RULE_SOURCE_ROOT, `${ruleId}.json`));
  return valid(record) && record.ruleId === ruleId ? record : null;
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
  let names: string[];
  try {
    names = await readdir(resolve(root, RULE_SOURCE_ROOT));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const ruleIds = names.flatMap((name) => /^(rule_[a-f0-9]{24})\.json$/u.exec(name)?.[1] ?? []);
  const later = await rulesSaidLater(root, ruleIds, saidAt);
  return later.map((ruleId) => `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${ruleId}.md`);
}

/**
 * When the newest of these messages was said; null when no time is known. The messages of one
 * statement all have a time or none has, so an unknown time beside a known one is that of earlier
 * words the owner has since stated again.
 */
export function newestSaidAt(messages: readonly { saidAt: string | null }[]): string | null {
  const times = messages.flatMap(({ saidAt }) => (saidAt === null ? [] : [saidAt]));
  return times.sort().at(-1) ?? null;
}
