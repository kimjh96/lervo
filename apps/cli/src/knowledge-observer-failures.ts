// The detached `observe-knowledge` process runs after each `Stop` with nobody reading its output, so
// a failure it swallowed left no record: an unopenable observer slot lock or a failed observation
// kept the deliveries waiting with no sign why (pli_85ab3e21, owner rule rule_71ba2fb3). Each part
// of a run now keeps its latest failure here, with when it began and how often it came back, until
// that part next succeeds, and the attention report shows it as `knowledge_observer_failed`.
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

/**
 * - `observer`: the run as a whole: the observer slot, the store it opens, and the rules and
 *   memory it reads; a failure here observed nothing.
 * - `rule_checks`: recording the ended turns' rule checks; the deliveries were still observed.
 * - `session`: observing one session's transcript; the other sessions were still observed.
 */
export const KNOWLEDGE_OBSERVER_STEPS = ["observer", "rule_checks", "session"] as const;
export type KnowledgeObserverStep = (typeof KNOWLEDGE_OBSERVER_STEPS)[number];

export interface KnowledgeObserverFailure {
  readonly step: KnowledgeObserverStep;
  /** Why the step failed last, at most `KNOWLEDGE_OBSERVER_FAILURE_CODE_LENGTH` characters. */
  readonly code: string;
  /** The first failure since the step last succeeded, and the newest. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** Runs that failed since the step last succeeded. */
  readonly failures: number;
}

/** One private record per checkout, beside the other knowledge hook records. */
export const KNOWLEDGE_OBSERVER_FAILURES = ".lervo/state/knowledge/observer-failures.json";
export const KNOWLEDGE_OBSERVER_FAILURE_CODE_LENGTH = 200;
const MAXIMUM_BYTES = 16 * 1024;

const isStep = (value: string): value is KnowledgeObserverStep =>
  (KNOWLEDGE_OBSERVER_STEPS as readonly string[]).includes(value);

/** The error's code, when it has one, and its message, cut to the kept length. */
export function knowledgeObserverFailureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message || error.name : String(error);
  return (
    typeof code === "string" && !message.includes(code) ? `${code}: ${message}` : message
  ).slice(0, KNOWLEDGE_OBSERVER_FAILURE_CODE_LENGTH);
}

/** The failing steps of the checkout at `root`, each checked field by field; none when unread. */
export async function readKnowledgeObserverFailures(
  root: string,
): Promise<readonly KnowledgeObserverFailure[]> {
  const file = await readPrivateJsonFile(resolve(root, KNOWLEDGE_OBSERVER_FAILURES), MAXIMUM_BYTES);
  if (file.status !== "read") return [];
  const steps = (file.value as { steps?: unknown } | null)?.steps;
  if (typeof steps !== "object" || steps === null || Array.isArray(steps)) return [];
  const failures: KnowledgeObserverFailure[] = [];
  for (const [step, value] of Object.entries(steps as Record<string, unknown>)) {
    const kept = value as Record<string, unknown> | null;
    if (
      !isStep(step) ||
      typeof kept !== "object" ||
      kept === null ||
      typeof kept.code !== "string" ||
      typeof kept.firstAt !== "string" ||
      typeof kept.lastAt !== "string" ||
      !Number.isSafeInteger(kept.failures) ||
      (kept.failures as number) < 1
    )
      continue;
    failures.push({
      step,
      code: kept.code.slice(0, KNOWLEDGE_OBSERVER_FAILURE_CODE_LENGTH),
      firstAt: kept.firstAt,
      lastAt: kept.lastAt,
      failures: kept.failures as number,
    });
  }
  return failures.sort(
    (left, right) =>
      KNOWLEDGE_OBSERVER_STEPS.indexOf(left.step) - KNOWLEDGE_OBSERVER_STEPS.indexOf(right.step),
  );
}

/**
 * Keeps how `step` ended in this run: `code` when it failed, or null when it succeeded, which
 * clears its failure. The file is replaced whole without a lock, so of two observers ending in the
 * same instant one outcome may be lost; the next run of the step records it again.
 */
export async function keepKnowledgeObserverStep(
  root: string,
  step: KnowledgeObserverStep,
  code: string | null,
  now: Date,
): Promise<void> {
  const earlier = await readKnowledgeObserverFailures(root);
  const was = earlier.find((failure) => failure.step === step);
  if (code === null && was === undefined) return;
  const at = now.toISOString();
  const others = earlier.filter((failure) => failure.step !== step);
  const steps =
    code === null
      ? others
      : [
          ...others,
          {
            step,
            code: code.slice(0, KNOWLEDGE_OBSERVER_FAILURE_CODE_LENGTH),
            firstAt: was?.firstAt ?? at,
            lastAt: at,
            failures: (was?.failures ?? 0) + 1,
          },
        ];
  await writePrivateJsonFile(resolve(root, KNOWLEDGE_OBSERVER_FAILURES), {
    schemaVersion: 1,
    steps: Object.fromEntries(steps.map(({ step: name, ...failure }) => [name, failure])),
  });
}

/** Clears every kept step, writing only when one was kept. */
export async function clearKnowledgeObserverFailures(root: string): Promise<void> {
  if ((await readKnowledgeObserverFailures(root)).length === 0) return;
  await writePrivateJsonFile(resolve(root, KNOWLEDGE_OBSERVER_FAILURES), {
    schemaVersion: 1,
    steps: {},
  });
}
