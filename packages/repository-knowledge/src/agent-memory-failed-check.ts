/**
 * What a failed check of a pushed commit teaches the agent that pushed it (ADR-0896): the check, why
 * it failed in the check's own words, and the checks that failed only because it did. Pure: callers
 * read the forge, the files, and the store.
 */
import { AGENT_MEMORY_TEXT_LIMIT, type AgentMemoryEntry } from "./agent-memory-entry.js";
import { sha256 } from "./integrity.js";
import { shortCommit } from "./short-commit.js";

const SUBJECT_PREFIX = "failed-check/";
const SUBJECT_KEY_LENGTH = 16;
const NAME_LIMIT = 80;
/** One line of a reason: a longer one, such as a printed diff, would push out the lines around it. */
const REASON_LINE_LIMIT = 200;
/** Follower names one lesson spells; the rest are counted. */
const FOLLOWER_LIMIT = 3;

/** One run of a check on a commit, as any forge reports it. */
export interface CheckRun {
  readonly id: string;
  /** The attempt it ran in: the runs started together, whose later checks may only report the earlier. */
  readonly group: string;
  /** Which check this is a run of. Two checks that only share a name differ in it; reruns do not. */
  readonly check: string;
  readonly name: string;
  /** Whether it ran nothing itself and only repeats what other runs found. */
  readonly report: boolean;
  /** Null while it has not finished; `none` when it was skipped or judged nothing. */
  readonly outcome: "failed" | "passed" | "cancelled" | "none" | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/** A failed run with what it said. */
export interface FailedCheck {
  readonly check: CheckRun;
  /** Its own words, in lines; null when it gave none. */
  readonly reason: string | null;
  /** Whether the words could not be read, which is not the same as giving none. */
  readonly unread: boolean;
  /** The files of the change the reason names. */
  readonly files: readonly string[];
  /** The files the reason gives as where it failed, in the change or not. */
  readonly places: readonly string[];
}

export interface FailedCheckLesson {
  readonly subject: string;
  readonly text: string;
  readonly files: readonly string[];
  readonly places: readonly string[];
}

/** Whether the entry is a check that failed on its agent's push. */
export function isFailedCheckLesson(entry: AgentMemoryEntry): boolean {
  return entry.source.origin === "observed" && entry.subject.startsWith(SUBJECT_PREFIX);
}

/** Oldest first; a run whose start is unknown follows none, so it comes first. */
function byStart(left: CheckRun, right: CheckRun): number {
  const started = ({ startedAt }: CheckRun) => (startedAt === null ? 0 : Date.parse(startedAt));
  return started(left) - started(right) || (left.id < right.id ? -1 : 1);
}

/** Whether `later` started once `earlier` had finished; unknown times say no. */
function startedAfter(later: CheckRun, earlier: CheckRun): boolean {
  if (later.startedAt === null || earlier.completedAt === null) return false;
  return Date.parse(later.startedAt) >= Date.parse(earlier.completedAt);
}

/**
 * The runs that failed and were not run again to an end. A cancelled or skipped rerun judged
 * nothing, so the failure before it stands. A report counts only when nothing it could repeat
 * failed, and then once, by its newest words.
 */
export function failedChecks(runs: readonly CheckRun[]): CheckRun[] {
  const failed = runs.filter(
    (run) =>
      run.outcome === "failed" &&
      !runs.some(
        (other) =>
          other.id !== run.id &&
          other.check === run.check &&
          (other.outcome === "passed" || other.outcome === "failed") &&
          startedAfter(other, run),
      ),
  );
  const own = failed.filter(({ report }) => !report);
  if (own.length > 0) return own;
  const newest = new Map<string, CheckRun>();
  for (const run of [...failed].sort(byStart)) newest.set(run.check, run);
  return [...newest.values()];
}

/**
 * Whether no open run can still change which failures stand. A report is left out once a run failed
 * of its own, so one nobody closed, as on a head a later push replaced, holds nothing back then.
 */
export function checksSettled(runs: readonly CheckRun[]): boolean {
  const open = runs.filter(({ outcome }) => outcome === null);
  if (open.some(({ report }) => !report)) return false;
  return open.length === 0 || failedChecks(runs).some(({ report }) => !report);
}

const clip = (text: string, limit: number) => {
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join("")}…`;
};

/** The last whole lines within `limit` characters: a check says what is wrong at its end. */
function reasonTail(reason: string, limit: number): string {
  const lines = reason
    .split("\n")
    .map((line) => clip(line.replace(/\s+/gu, " ").trim(), REASON_LINE_LIMIT))
    .filter((line) => line !== "");
  const left = (count: number) => `[${count} earlier lines not kept] `;
  const lengthFrom = (from: number) =>
    [...`${from === 0 ? "" : left(from)}${lines.slice(from).join(" | ")}`].length;
  let from = Math.max(0, lines.length - 1);
  while (from > 0 && lengthFrom(from - 1) <= limit) from -= 1;
  // Naming what is left out can cost more than the lines it names.
  if (lengthFrom(0) <= limit) from = 0;
  return clip(`${from === 0 ? "" : left(from)}${lines.slice(from).join(" | ")}`, limit);
}

/** Commits, line numbers, and durations change with every run; the same failure keeps one subject. */
const withoutRunValues = (text: string) =>
  text.replace(/\b[0-9a-f]{7,64}\b/gu, "0").replace(/\d+/gu, "0");

function followersText(names: readonly string[]): string {
  if (names.length === 0) return "";
  const shown = names.slice(0, FOLLOWER_LIMIT).map((name) => clip(name, NAME_LIMIT / 2));
  const more = names.length - shown.length;
  return ` Then failed: ${shown.join(", ")}${more === 0 ? "" : `, and ${more} more`}.`;
}

/**
 * The failures as lessons, each with the checks that only followed it: one that started after
 * another of its group had failed and names no file of the change, such as a summary of the jobs
 * before it. One that followed only a cancelled run of its group teaches nothing, unless its reason
 * could not be read: what it names is then unknown. Failures that say the same are one lesson.
 * `runs` are all runs of the commit.
 */
export function failedCheckLessons(
  commit: string,
  failures: readonly FailedCheck[],
  runs: readonly CheckRun[],
): FailedCheckLesson[] {
  const cancelled = runs.filter(({ outcome }) => outcome === "cancelled");
  const causes: { readonly failure: FailedCheck; readonly followers: string[] }[] = [];
  for (const failure of [...failures].sort((left, right) => byStart(left.check, right.check))) {
    const follows = (earlier: CheckRun) =>
      failure.files.length === 0 &&
      earlier.group === failure.check.group &&
      startedAfter(failure.check, earlier);
    const cause = causes.find(({ failure: earlier }) => follows(earlier.check));
    if (cause !== undefined) cause.followers.push(failure.check.name);
    else if (failure.unread || !cancelled.some(follows)) causes.push({ failure, followers: [] });
  }
  const lessons = causes.map(({ failure, followers }) => {
    const { check, reason, unread, files, places } = failure;
    const head = `Check "${clip(check.name, NAME_LIMIT)}" failed at ${shortCommit(commit)}: `;
    const tail = followersText([...new Set(followers)]);
    const room = AGENT_MEMORY_TEXT_LIMIT - [...head].length - [...tail].length;
    const said = unread
      ? "its reason could not be read."
      : reason === null || reason.trim() === ""
        ? "it gave no reason."
        : reasonTail(reason, room);
    const key = sha256(`${check.name}\n${withoutRunValues(said)}`).slice("sha256:".length);
    return {
      subject: `${SUBJECT_PREFIX}${key.slice(0, SUBJECT_KEY_LENGTH)}`,
      text: `${head}${said}${tail}`,
      files,
      places,
    };
  });
  return [...new Map(lessons.map((lesson) => [lesson.subject, lesson])).values()];
}
