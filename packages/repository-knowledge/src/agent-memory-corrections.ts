import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";

/**
 * The correction measures of the agent memory report (ADR-0726, "Agent memory performance"): how
 * often committed work is corrected where its worker held a lesson on its paths, where it did not,
 * and on the same paths before the lesson existed, and how often a worker is corrected again where
 * it was corrected before. Pure: the caller reads the records, Git, and the knowledge store.
 */

/** One committed piece of work, not a review. */
export interface CorrectedWorkInput {
  readonly itemId: string;
  /** The worker's agent ID. */
  readonly agentId: string;
  /** When its first committed result was given. */
  readonly resultAt: string;
  /** The paths its result's commit changed; null when Git could not read the commit. */
  readonly paths: readonly string[] | null;
  /** When it got a `problem` verdict or was sent back, oldest first; empty when never. */
  readonly correctedAt: readonly string[];
}

/** One memory entry whose text reached its agent. */
export interface LessonInput {
  readonly memoryId: string;
  readonly agentId: string;
  /** The entry's scope path globs; an entry without any is about no path. */
  readonly paths: readonly string[];
  /** When what it says was said (`agentMemorySaidAt`). */
  readonly saidAt: string;
  /** When its text first reached a session of its agent. */
  readonly firstTextAt: string;
}

export interface CorrectionRate {
  readonly works: number;
  readonly corrected: number;
  /** `corrected` over `works`, or null for no works. */
  readonly share: number | null;
}

export interface AgentMemoryCorrections {
  /** Every work whose first result falls in the window: the baseline's count. */
  readonly all: CorrectionRate;
  /** Works in the window whose commit Git could not read, so neither with nor without a lesson. */
  readonly pathsUnread: number;
  /** Works in the window whose worker held a lesson on one of its paths before its result. */
  readonly withLesson: CorrectionRate;
  /** Works, from any time and any worker, on those lessons' paths before each lesson was said. */
  readonly beforeLesson: CorrectionRate;
  /** Works in the window whose paths had no lesson of their worker. */
  readonly withoutLesson: CorrectionRate;
  /** Corrected works in the window whose worker was corrected before on one of the same paths. */
  readonly repeated: { readonly corrected: number; readonly repeated: number };
}

/** Works with a lesson a correction rate needs before it says anything (the performance page). */
export const AGENT_MEMORY_REPORT_LESSON_WORKS = 30;

function rate(works: readonly CorrectedWorkInput[], until: string): CorrectionRate {
  const corrected = works.filter((work) => correctedBefore(work, until)).length;
  return {
    works: works.length,
    corrected,
    share: works.length === 0 ? null : corrected / works.length,
  };
}

/** Whether it was corrected before `until`. */
function correctedBefore(work: CorrectedWorkInput, until: string): boolean {
  return work.correctedAt.some((at) => at < until);
}

const touches = (lesson: LessonInput, paths: readonly string[]): boolean =>
  lesson.paths.some((glob) => paths.some((path) => knowledgeGlobMatch(glob, path) !== null));

/**
 * The correction measures over `[since, until)`. `works` is every committed work up to `until`,
 * from any time, so work before a lesson and earlier corrections are seen; `lessons` is every entry
 * whose text reached its agent.
 */
export function measureAgentMemoryCorrections(input: {
  readonly works: readonly CorrectedWorkInput[];
  readonly lessons: readonly LessonInput[];
  readonly since: string;
  readonly until: string;
}): AgentMemoryCorrections {
  const { since, until } = input;
  const known = input.works.filter((work) => work.resultAt < until);
  const inWindow = known.filter((work) => work.resultAt >= since);
  const read = inWindow.filter((work) => work.paths !== null);
  const held = (work: CorrectedWorkInput) =>
    input.lessons.filter(
      (lesson) =>
        lesson.agentId === work.agentId &&
        lesson.firstTextAt < work.resultAt &&
        touches(lesson, work.paths ?? []),
    );
  const withLesson = read.filter((work) => held(work).length > 0);
  const lessonsHeld = new Map(
    withLesson.flatMap((work) => held(work)).map((lesson) => [lesson.memoryId, lesson]),
  );
  const before = known.filter(
    (work) =>
      work.paths !== null &&
      [...lessonsHeld.values()].some(
        (lesson) => work.resultAt < lesson.saidAt && touches(lesson, work.paths ?? []),
      ),
  );
  return {
    all: rate(inWindow, until),
    pathsUnread: inWindow.length - read.length,
    withLesson: rate(withLesson, until),
    beforeLesson: rate(before, until),
    withoutLesson: rate(
      read.filter((work) => held(work).length === 0),
      until,
    ),
    repeated: repeatedCorrections(known, read, until),
  };
}

/** Of the corrected works in `measured`, those whose worker was corrected earlier on a shared path. */
function repeatedCorrections(
  known: readonly CorrectedWorkInput[],
  measured: readonly CorrectedWorkInput[],
  until: string,
): AgentMemoryCorrections["repeated"] {
  const firstCorrection = (work: CorrectedWorkInput) =>
    work.correctedAt.find((at) => at < until) ?? null;
  const correctedEarlier = known.filter(
    (work) => work.paths !== null && correctedBefore(work, until),
  );
  let corrected = 0;
  let repeated = 0;
  for (const work of measured) {
    const at = firstCorrection(work);
    if (at === null) continue;
    corrected += 1;
    const paths = new Set(work.paths);
    const again = correctedEarlier.some(
      (earlier) =>
        earlier.itemId !== work.itemId &&
        earlier.agentId === work.agentId &&
        firstCorrection(earlier)! < at &&
        earlier.paths!.some((path) => paths.has(path)),
    );
    if (again) repeated += 1;
  }
  return { corrected, repeated };
}
