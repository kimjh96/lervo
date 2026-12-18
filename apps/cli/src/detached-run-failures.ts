// A detached hook worker runs with nobody reading its output, so a failure it swallowed left no
// record (pli_85ab3e21, pli_47954897, owner rule rule_71ba2fb3). Each part of such a run keeps its
// latest failure in one private file per checkout, with when it began and how often it came back,
// until that part next succeeds; the attention report shows what is kept.
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

export interface DetachedRunFailure<Step extends string> {
  readonly step: Step;
  /** Why the step failed last, at most `DETACHED_RUN_FAILURE_CODE_LENGTH` characters. */
  readonly code: string;
  /** The first failure since the step last succeeded, and the newest. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** Runs that failed since the step last succeeded. */
  readonly failures: number;
}

export const DETACHED_RUN_FAILURE_CODE_LENGTH = 200;
const MAXIMUM_BYTES = 16 * 1024;

/** The error's code, when it has one, and its message, cut to the kept length. */
export function detachedRunFailureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message || error.name : String(error);
  return (
    typeof code === "string" && !message.includes(code) ? `${code}: ${message}` : message
  ).slice(0, DETACHED_RUN_FAILURE_CODE_LENGTH);
}

/** The kept failures of one worker: its file, relative to the checkout, and its steps in order. */
export class DetachedRunFailures<Step extends string> {
  constructor(
    readonly file: string,
    readonly steps: readonly Step[],
  ) {}

  /** The failing steps of the checkout at `root`, each checked field by field; none when unread. */
  async read(root: string): Promise<readonly DetachedRunFailure<Step>[]> {
    const file = await readPrivateJsonFile(resolve(root, this.file), MAXIMUM_BYTES);
    if (file.status !== "read") return [];
    const steps = (file.value as { steps?: unknown } | null)?.steps;
    if (typeof steps !== "object" || steps === null || Array.isArray(steps)) return [];
    const failures: DetachedRunFailure<Step>[] = [];
    for (const [step, value] of Object.entries(steps as Record<string, unknown>)) {
      const kept = value as Record<string, unknown> | null;
      if (
        !(this.steps as readonly string[]).includes(step) ||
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
        step: step as Step,
        code: kept.code.slice(0, DETACHED_RUN_FAILURE_CODE_LENGTH),
        firstAt: kept.firstAt,
        lastAt: kept.lastAt,
        failures: kept.failures as number,
      });
    }
    return failures.sort(
      (left, right) => this.steps.indexOf(left.step) - this.steps.indexOf(right.step),
    );
  }

  /**
   * Keeps how `step` ended in this run: `code` when it failed, or null when it succeeded, which
   * clears its failure. The file is replaced whole without a lock, so of two runs ending in the
   * same instant one outcome may be lost; the next run of the step records it again.
   */
  async keep(root: string, step: Step, code: string | null, now: Date): Promise<void> {
    const earlier = await this.read(root);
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
              code: code.slice(0, DETACHED_RUN_FAILURE_CODE_LENGTH),
              firstAt: was?.firstAt ?? at,
              lastAt: at,
              failures: (was?.failures ?? 0) + 1,
            },
          ];
    await writePrivateJsonFile(resolve(root, this.file), {
      schemaVersion: 1,
      steps: Object.fromEntries(steps.map(({ step: name, ...failure }) => [name, failure])),
    });
  }

  /** Clears every kept step, writing only when one was kept. */
  async clear(root: string): Promise<void> {
    if ((await this.read(root)).length === 0) return;
    await writePrivateJsonFile(resolve(root, this.file), { schemaVersion: 1, steps: {} });
  }
}
