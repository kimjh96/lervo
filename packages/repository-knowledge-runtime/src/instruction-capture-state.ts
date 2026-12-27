import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { InstructionCaptureSurface } from "@lervo/repository-knowledge";

import { INSTRUCTION_CAPTURE_ROOT, readPrivate } from "./instruction-capture-private-file.js";

/**
 * Rebuildable capture bookkeeping (ADR-0467): the hourly and daily budget windows, tombstones
 * that stop a turn from being assessed twice, and held items that wait for the owner. Held items
 * contain only the provider's normalized title and statement, never owner or agent turn text.
 */
const STATE_FILE = "state.json";
export const INSTRUCTION_CAPTURE_STATE_PATH = `${INSTRUCTION_CAPTURE_ROOT}/${STATE_FILE}`;

export const MAXIMUM_ASSESSMENTS_PER_CYCLE = 4;
export const MAXIMUM_ASSESSMENTS_PER_HOUR = 12;
export const MAXIMUM_ASSESSMENTS_PER_DAY = 60;
/**
 * One assessment with its cross-check spends about 32k tokens. The daily token budget covers every
 * assessment the daily count allows, so the count, not the tokens, bounds a busy day; a flat
 * 200k stopped capture after about 13 turns.
 */
export const MAXIMUM_CAPTURE_TOKENS_PER_ASSESSMENT = 32_000;
export const MAXIMUM_CAPTURE_TOKENS_PER_DAY =
  MAXIMUM_ASSESSMENTS_PER_DAY * MAXIMUM_CAPTURE_TOKENS_PER_ASSESSMENT;
const MAXIMUM_TOMBSTONES = 256;
const TOMBSTONE_RETENTION_MILLISECONDS = 7 * 86_400_000;
const MAXIMUM_HELD_ITEMS = 16;
const HELD_RETENTION_MILLISECONDS = 30 * 86_400_000;
const MAXIMUM_CLOSED_ITEMS = 64;
const MAXIMUM_STATE_BYTES = 256 * 1024;

/**
 * Lervo's own unresolved capture work (ADR-0561); none of it waits for the owner. `decision`: a
 * settled choice the owner stated, for Lervo to record in canonical documents.
 * `cross_check_disagreement`: a captured rule the independent cross-check rejected.
 * `owner_words_unmatched`: a rule an agent submitted that the owner's words did not confirm
 * (`instruction-capture-held-rule.ts`). `rule_needs_clarification`: written only before ADR-0561,
 * read so older state still projects.
 */
export interface HeldCapture {
  captureId: string;
  kind:
    "decision" | "cross_check_disagreement" | "owner_words_unmatched" | "rule_needs_clarification";
  source: InstructionCaptureSurface;
  title: string;
  statement: string;
  subjectKey: string | null;
  summaryHash: string;
  capturedAt: string;
  /** Why an unconfirmed rule was not stored. */
  reasonIds?: string[];
  /** ADR-0809: the rule this held restatement would replace; that rule stays in force. */
  restates?: string;
  /** When an unconfirmed rule is removed unless it is stored or dismissed; set seven days before. */
  removeAfter?: string;
  /**
   * ADR-0710: the last held-capture review that left it held, against which rule catalog. `failed`:
   * the review could not finish, so the item stays held and is reviewed again after an hour.
   */
  reviewed?: { at: string; catalogDigest: string; verdict: "open" | "failed" };
  /**
   * ADR-0710: why it is no longer held: `covered_by:<rule-id>` or `feature_decision_not_rule`. A
   * closed item is no Lervo debt, is never reviewed or held again, and is kept 30 days as the record.
   */
  closed?: { at: string; reasonId: string };
  /**
   * ADR-0710: when someone brought a closed item back with `--reopen`. It is held again as it was,
   * for another 30 days counted from here (`capturedAt` is kept), and no review closes it again:
   * the one who reopened it decided.
   */
  reopenedAt?: string;
}

const COVERED_RULE_UNKNOWNS = [
  /** The reading named no owner rule: nothing, a waiting rule, or another instruction file. */
  "covered_rule_unnamed",
  /** The rule it named is not in force, or its text cannot be read. */
  "covered_rule_not_in_force",
  /** The independent check did not agree that the words say the rule it named. */
  "covered_rule_unconfirmed",
] as const;

/** Why covered words gave no rule a new time. */
export type CoveredRuleUnknown = (typeof COVERED_RULE_UNKNOWNS)[number];

export function isCoveredRuleUnknown(outcome: unknown): outcome is CoveredRuleUnknown {
  return (COVERED_RULE_UNKNOWNS as readonly unknown[]).includes(outcome);
}

export interface InstructionCaptureState {
  schemaVersion: 1;
  budget: {
    day: string;
    hour: string;
    assessmentsToday: number;
    assessmentsThisHour: number;
    tokensToday: number;
  };
  /**
   * `coveredUnknown`: the words state a rule again that took no new time from them (ADR-0938).
   * `statedBy`: the rule from the same words that already stated them, so none was stored
   * (ADR-0979).
   */
  assessed: Array<{
    captureId: string;
    at: string;
    coveredUnknown?: CoveredRuleUnknown;
    statedBy?: string;
  }>;
  held: HeldCapture[];
  /** ADR-0710: held items a review closed, each with `closed`; 64 for 30 days. */
  closed?: HeldCapture[];
  lastCycleAt: string | null;
  /**
   * Set while owner turns are queued but this host has no background-work authority (no active
   * delegation for its provider); cleared by the next assessment or an empty queue (ADR-0467).
   */
  authorityBlocked?: { since: string; queuedCount: number } | null;
}

export function emptyInstructionCaptureState(): InstructionCaptureState {
  return {
    schemaVersion: 1,
    budget: { day: "", hour: "", assessmentsToday: 0, assessmentsThisHour: 0, tokensToday: 0 },
    assessed: [],
    held: [],
    lastCycleAt: null,
  };
}

function isCaptureState(value: unknown): value is InstructionCaptureState {
  const state = value as Partial<InstructionCaptureState> | null;
  return (
    typeof state === "object" &&
    state !== null &&
    state.schemaVersion === 1 &&
    typeof state.budget === "object" &&
    state.budget !== null &&
    Array.isArray(state.assessed) &&
    Array.isArray(state.held)
  );
}

/**
 * The state, or an empty one when there is none. A damaged file is moved aside whole first; one
 * that does not open throws, so no caller takes it for empty and writes over what it holds.
 */
export async function readInstructionCaptureState(root: string): Promise<InstructionCaptureState> {
  const value = await readPrivate(
    root,
    INSTRUCTION_CAPTURE_ROOT,
    STATE_FILE,
    MAXIMUM_STATE_BYTES,
    isCaptureState,
  );
  return value === null ? emptyInstructionCaptureState() : (value as InstructionCaptureState);
}

/**
 * When an item's 30 days as held began: when it was reopened, or else when it was captured. Its
 * `capturedAt` always stays when the owner's words were first captured.
 */
export function heldSince(entry: HeldCapture): string {
  return entry.reopenedAt ?? entry.capturedAt;
}

/** Applies retention bounds before every write so the file cannot grow with operation count. */
export function compactInstructionCaptureState(
  state: InstructionCaptureState,
  now: Date,
): InstructionCaptureState {
  const at = now.getTime();
  return {
    ...state,
    assessed: state.assessed
      .filter((entry) => at - Date.parse(entry.at) < TOMBSTONE_RETENTION_MILLISECONDS)
      .slice(-MAXIMUM_TOMBSTONES),
    held: state.held
      .filter((entry) => at - Date.parse(heldSince(entry)) < HELD_RETENTION_MILLISECONDS)
      .slice(-MAXIMUM_HELD_ITEMS),
    ...(state.closed === undefined
      ? {}
      : {
          closed: state.closed
            .filter(
              (entry) =>
                entry.closed !== undefined &&
                at - Date.parse(entry.closed.at) < HELD_RETENTION_MILLISECONDS,
            )
            .slice(-MAXIMUM_CLOSED_ITEMS),
        }),
  };
}

export async function writeInstructionCaptureState(
  root: string,
  state: InstructionCaptureState,
  now: Date,
): Promise<void> {
  let directory = resolve(root);
  for (const part of INSTRUCTION_CAPTURE_ROOT.split("/")) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  const temporary = resolve(directory, `.state-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(compactInstructionCaptureState(state, now))}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await chmod(temporary, 0o600);
    await rename(temporary, resolve(root, INSTRUCTION_CAPTURE_STATE_PATH));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Rolls the hourly and daily windows forward; counters reset when their window changes. */
export function currentCaptureBudget(
  state: InstructionCaptureState,
  now: Date,
): InstructionCaptureState["budget"] {
  const day = now.toISOString().slice(0, 10);
  const hour = now.toISOString().slice(0, 13);
  return {
    day,
    hour,
    assessmentsToday: state.budget.day === day ? state.budget.assessmentsToday : 0,
    assessmentsThisHour: state.budget.hour === hour ? state.budget.assessmentsThisHour : 0,
    tokensToday: state.budget.day === day ? state.budget.tokensToday : 0,
  };
}

export function captureBudgetAvailable(budget: InstructionCaptureState["budget"]): boolean {
  return (
    budget.assessmentsThisHour < MAXIMUM_ASSESSMENTS_PER_HOUR &&
    budget.assessmentsToday < MAXIMUM_ASSESSMENTS_PER_DAY &&
    budget.tokensToday < MAXIMUM_CAPTURE_TOKENS_PER_DAY
  );
}

/** One attention record, not silent holding, when this host may not spend on assessment. */
export function authorityBlocked(
  state: InstructionCaptureState,
  deferred: string | null,
  remaining: number,
  now: Date,
): { since: string; queuedCount: number } | null {
  return deferred === "knowledge_authority_unavailable" && remaining > 0
    ? { since: state.authorityBlocked?.since ?? now.toISOString(), queuedCount: remaining }
    : null;
}
