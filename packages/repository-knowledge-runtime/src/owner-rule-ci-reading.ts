// ADR-0959: one reading of the workflow runs a day's owner rule report needs, outside the resident's
// full cycle, whose one slot on the Mac every repository waits for. It reads one `gh` answer at a
// time and keeps each run as it is read, so a reading cut short, refused, or run again asks only for
// runs not stored yet and for runs that had not ended.
import { lstat } from "node:fs/promises";

import type { KnowledgeRuleCiCheck } from "@lervo/repository-knowledge";

import { CheckForgeError } from "./check-forge-error.js";
import { actionCheckWindow } from "./owner-rule-action-check-section.js";
import { ghOwnerRuleCiForge, type OwnerRuleCiForge } from "./owner-rule-ci-forge.js";
import {
  namesOwnerRuleCiPoint,
  ownerRuleCiReadingEndsAt,
  ownerRuleCiRunDays,
  ownerRuleCiWorkflows,
} from "./owner-rule-ci-results.js";
import {
  keepCiRunsOf,
  readCiReadingState,
  readStoredCiRuns,
  storeCiRun,
  writeCiReadingState,
  type FailingCiReading,
  type StoredCiRun,
} from "./owner-rule-ci-runs.js";
import type { OwnerRuleCiUnreadCode } from "./owner-rule-ci-unread.js";
import {
  ownerRuleDayReportPath,
  ownerRuleReportDay,
  readReportedRules,
  reportedRuleInForce,
  type ReportedRules,
} from "./owner-rule-day-report.js";
import { readKnowledgeRuleCiChecks } from "./knowledge-rule-enforcement-place.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * A reading gives up, and leaves the day's `ci` counts unknown, once it has read nothing new for
 * this long and this many times. The count keeps a Mac that slept from giving up as it wakes. A
 * reading that fails once the report no longer waits for it gives up at once.
 */
export const CI_READING_GIVES_UP = { milliseconds: 2 * 60 * 60 * 1000, failures: 8 } as const;

export type OwnerRuleCiReadingOutcome =
  /** Nothing to read before `at`: the day is read, its report is written, or no rule needs it. */
  | { status: "not_due"; at: number }
  /** The day's reading ended, with its runs stored or with the reason it gave up. */
  | { status: "settled"; asked: number; stored: number }
  /** To be tried again, at `by` at the latest: the report waits no longer than that. */
  | { status: "failed"; code: OwnerRuleCiUnreadCode; failures: number; by: number }
  /** The resident stopped; the runs read so far stay. */
  | { status: "stopped" };

export interface OwnerRuleCiReadingInput {
  root: string;
  now: () => number;
  stopped: () => boolean;
  rules?: () => Promise<ReportedRules>;
  ciChecks?: () => Promise<readonly KnowledgeRuleCiCheck[]>;
  forge?: OwnerRuleCiForge;
}

/** A step's own failure under its fixed code; the forge's failures name theirs. */
class ReadingFailure extends Error {
  constructor(readonly code: OwnerRuleCiUnreadCode) {
    super(code);
  }
}

const failingAs = (code: OwnerRuleCiUnreadCode) => () => {
  throw new ReadingFailure(code);
};

/** When the day after the one now reported is first read. */
const nextDueAt = (day: string) => Date.parse(actionCheckWindow(day).to) + DAY_MS;

/** When a reading may be due: now, or once the next day's report can be written. */
export async function ownerRuleCiReadingDueAt(root: string, now: number): Promise<number> {
  const day = ownerRuleReportDay(undefined, new Date(now));
  const from = Date.parse(actionCheckWindow(day).to);
  if (now < from) return from;
  const written = await lstat(ownerRuleDayReportPath(root, day)).catch(() => null);
  return written === null ? now : nextDueAt(day);
}

/**
 * Whether reading a run moved the day on: it is new, was run again, or has ended since. A run that
 * still has not ended is asked about at every reading, so reading it again is no progress.
 */
const movedOn = (known: StoredCiRun | undefined, run: StoredCiRun) =>
  known === undefined || known.attempt !== run.attempt || (run.completed && !known.completed);

/** Reads and stores what the workflows' runs of the day still miss; null when it was stopped. */
async function readRuns(
  input: OwnerRuleCiReadingInput,
  day: string,
  workflows: readonly string[],
  count: { listed: number; asked: number; stored: number; movedOn: number },
): Promise<true | null> {
  const forge = input.forge ?? ghOwnerRuleCiForge(input.root);
  const days = ownerRuleCiRunDays(day);
  for (const created of days) {
    const kept = await readStoredCiRuns(input.root, created).catch(failingAs("ci_runs_unkept"));
    for (const workflow of workflows) {
      if (input.stopped()) return null;
      const runs = await forge.runs(workflow.split("/").at(-1)!, created);
      count.asked += 1;
      count.listed += runs.length;
      for (const run of runs) {
        const known = kept.get(run.id);
        if (known?.completed === true && known.attempt === run.attempt) continue;
        if (input.stopped()) return null;
        const jobs = await forge.jobs(run.id);
        count.asked += 1;
        const read: StoredCiRun = {
          workflow,
          runId: run.id,
          attempt: run.attempt,
          completed: run.completed,
          jobs: jobs.filter(
            (job) =>
              job.completedAt !== null &&
              (job.conclusion === "success" || job.conclusion === "failure"),
          ),
        };
        // An unended run whose jobs stand as they did adds no line to the day's file.
        if (JSON.stringify(read) === JSON.stringify(known)) continue;
        await storeCiRun(input.root, created, read).catch(failingAs("ci_runs_unkept"));
        count.stored += 1;
        if (movedOn(known, read)) count.movedOn += 1;
      }
    }
  }
  await keepCiRunsOf(input.root, days).catch(failingAs("ci_runs_unkept"));
  return true;
}

/**
 * Reads the previous UTC day's runs when its report still waits for them. The day is settled as
 * `read` only once every run listed is stored, and as `unread` with its code once a reading has
 * kept failing with nothing new read.
 */
export async function runOwnerRuleCiReading(
  input: OwnerRuleCiReadingInput,
): Promise<OwnerRuleCiReadingOutcome> {
  const { root } = input;
  const day = ownerRuleReportDay(undefined, new Date(input.now()));
  const due = await ownerRuleCiReadingDueAt(root, input.now());
  if (due > input.now()) return { status: "not_due", at: due };
  const state = readCiReadingState(root);
  const earlier = state.failing?.day === day ? state.failing : null;
  const count = { listed: 0, asked: 0, stored: 0, movedOn: 0 };
  let workflows: string[] = [];
  try {
    const rules = await (input.rules ?? (() => readReportedRules(root)))().catch(() => null);
    // Without the rules no report is written either, and its own step says so each cycle; the
    // cycle that can read them again arms the next reading.
    if (rules === null) return { status: "not_due", at: nextDueAt(day) };
    const inForce = rules.rules.filter(reportedRuleInForce);
    if (!namesOwnerRuleCiPoint(inForce)) return { status: "not_due", at: nextDueAt(day) };
    const ciChecks = await (input.ciChecks ?? (() => readKnowledgeRuleCiChecks(root)))().catch(
      failingAs("ci_workflows_unreadable"),
    );
    workflows = ownerRuleCiWorkflows(inForce, ciChecks);
    const { settled } = state;
    if (
      workflows.length === 0 ||
      (settled?.day === day &&
        (settled.status === "unread" ||
          workflows.every((each) => settled.workflows.includes(each))))
    )
      return { status: "not_due", at: nextDueAt(day) };
    if ((await readRuns(input, day, workflows, count)) === null) return { status: "stopped" };
    await writeCiReadingState(root, {
      settled: { day, status: "read", workflows, runs: count.listed },
      failing: null,
    }).catch(failingAs("ci_runs_unkept"));
    return { status: "settled", asked: count.asked, stored: count.stored };
  } catch (error) {
    if (!(error instanceof CheckForgeError) && !(error instanceof ReadingFailure)) throw error;
    const before = count.movedOn > 0 ? null : earlier;
    const failing: FailingCiReading = {
      day,
      since: before?.since ?? new Date(input.now()).toISOString(),
      failures: (before?.failures ?? 0) + 1,
      code: error.code,
    };
    const by = ownerRuleCiReadingEndsAt(day);
    const over =
      input.now() >= by ||
      (failing.failures >= CI_READING_GIVES_UP.failures &&
        input.now() - Date.parse(failing.since) >= CI_READING_GIVES_UP.milliseconds);
    await writeCiReadingState(
      root,
      over
        ? { settled: { day, status: "unread", workflows, code: error.code }, failing: null }
        : { ...state, failing },
    );
    return over
      ? { status: "settled", asked: count.asked, stored: count.stored }
      : { status: "failed", code: error.code, failures: failing.failures, by };
  }
}
