// What the rule review (rule lifecycle, "The rule review") has already asked on this host: the rule
// set it last surveyed, each overlap and each ending the surveys named, and what the check of each
// said. A check that changes nothing publishes no version, so the store cannot say it ran; this
// host-private record does, and one pair of texts or one set of evidence is never judged twice.
import { lervoRelativePaths } from "@lervo/project";
import { resolve } from "node:path";

import type {
  KnowledgeRuleEndingCandidate,
  KnowledgeRuleSurvey,
} from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const STATE_ROOT = lervoRelativePaths.knowledgeState;
const STATE_FILE = "rule-review.json";
const LOCK_PATH = `${STATE_ROOT}/${STATE_FILE}.lock`;
const SCHEMA_VERSION = 1;

/** When something last ran, and what it said. */
export interface KnowledgeRuleReviewAttempt {
  at: string;
  /** What it decided, or why it decided nothing. */
  outcome: string;
  /** Runs without an answer since the last one that gave one; 0 when this one did. */
  failures: number;
}

export interface KnowledgeRuleReviewOverlap {
  /** The two rules, in the order of their IDs, with the text each had when the survey read it. */
  rules: [{ ruleId: string; contentHash: string }, { ruleId: string; contentHash: string }];
  checked: KnowledgeRuleReviewAttempt | null;
}

export interface KnowledgeRuleReviewEnding {
  candidate: KnowledgeRuleEndingCandidate;
  contentHash: string;
  /** When the project was last looked at for this ending. */
  lookedAt: string | null;
  /** The evidence the last answer was given on. */
  evidenceDigest: string | null;
  checked: KnowledgeRuleReviewAttempt | null;
}

export interface KnowledgeRuleReviewState {
  survey: (KnowledgeRuleReviewAttempt & { digest: string }) | null;
  overlaps: KnowledgeRuleReviewOverlap[];
  endings: KnowledgeRuleReviewEnding[];
}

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

/** Names an overlap by its two rules and their texts: the same texts are the same question. */
export function knowledgeRuleOverlapKey(
  overlap: Pick<KnowledgeRuleReviewOverlap, "rules">,
): string {
  return overlap.rules.map(({ ruleId, contentHash }) => `${ruleId} ${contentHash}`).join(" ");
}

/** Names an ending by its rule, that rule's text, and the sentence in question. */
export function knowledgeRuleEndingKey(
  ending: Pick<KnowledgeRuleReviewEnding, "candidate" | "contentHash">,
): string {
  return `${ending.candidate.ruleId} ${ending.contentHash} ${ending.candidate.quote}`;
}

/** The entries whose rules are in force with the text they were made on. */
export function currentKnowledgeRuleReviewState(
  state: KnowledgeRuleReviewState,
  contentHashes: ReadonlyMap<string, string>,
): KnowledgeRuleReviewState {
  return {
    survey: state.survey,
    overlaps: state.overlaps.filter(({ rules }) =>
      rules.every(({ ruleId, contentHash }) => contentHashes.get(ruleId) === contentHash),
    ),
    endings: state.endings.filter(
      ({ candidate, contentHash }) => contentHashes.get(candidate.ruleId) === contentHash,
    ),
  };
}

/** Whether two endings of one rule are about the same words, however much of them each quotes. */
function sameEnding(left: KnowledgeRuleEndingCandidate, right: KnowledgeRuleEndingCandidate) {
  return (
    left.ruleId === right.ruleId &&
    (left.quote.includes(right.quote) || right.quote.includes(left.quote))
  );
}

/**
 * The record with what a survey named. One survey does not name everything another did, so an entry
 * stands until its rule's text changes, and what was already checked keeps its answer.
 */
export function withKnowledgeRuleSurvey(
  state: KnowledgeRuleReviewState,
  survey: KnowledgeRuleSurvey,
  contentHashes: ReadonlyMap<string, string>,
): KnowledgeRuleReviewState {
  const subject = (ruleId: string) => ({ ruleId, contentHash: contentHashes.get(ruleId)! });
  const known = new Set(state.overlaps.map(knowledgeRuleOverlapKey));
  const overlaps = survey.overlaps
    .map(([first, second]): KnowledgeRuleReviewOverlap => ({
      rules: [subject(first), subject(second)],
      checked: null,
    }))
    .filter((overlap) => !known.has(knowledgeRuleOverlapKey(overlap)));
  const endings = survey.endings
    .filter((named) => !state.endings.some(({ candidate }) => sameEnding(candidate, named)))
    .map((candidate): KnowledgeRuleReviewEnding => ({
      candidate,
      contentHash: contentHashes.get(candidate.ruleId)!,
      lookedAt: null,
      evidenceDigest: null,
      checked: null,
    }));
  return {
    ...state,
    overlaps: [...state.overlaps, ...overlaps],
    endings: [...state.endings, ...endings],
  };
}
