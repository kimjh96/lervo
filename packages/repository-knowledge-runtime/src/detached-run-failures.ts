// A detached hook worker, or a step of the resident's cycle, runs with nobody reading its output, so
// a failure it swallowed left no record (pli_85ab3e21, pli_47954897, pli_3f687473, owner rule
// rule_71ba2fb3). Each part of such a run keeps its
// latest failure in one private file per checkout, with when it began and how often it came back,
// until that part next succeeds; the attention report shows what is kept.
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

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

/**
 * What a worker's record holds: its failing steps, or why the record that exists does not read.
 * An unreadable record is never read as no failure (Bora, pli_5b5e70e6).
 */
export type DetachedRunReading<Step extends string> =
  | { readonly status: "read"; readonly failures: readonly DetachedRunFailure<Step>[] }
  | { readonly status: "unreadable"; readonly path: string; readonly reason: "file" | "shape" };

/** The kept failures of one worker: its file, relative to the checkout, and its steps in order. */
export class DetachedRunFailures<Step extends string> {
  constructor(
    readonly file: string,
    readonly steps: readonly Step[],
  ) {}

  /**
   * The failing steps of the checkout at `root`, each checked field by field; none when the record
   * is absent. A record that exists and is not a regular file within 16 KiB, is not JSON, or holds
   * a step this CLI does not read is unreadable, not empty.
   */
  async read(root: string): Promise<DetachedRunReading<Step>> {
    const file = await readPrivateJsonFile(resolve(root, this.file), MAXIMUM_BYTES);
    if (file.status === "absent") return { status: "read", failures: [] };
    const unreadable = (reason: "file" | "shape") =>
      ({ status: "unreadable", path: this.file, reason }) as const;
    if (file.status !== "read") return unreadable("file");
    const record = file.value as { schemaVersion?: unknown; steps?: unknown } | null;
    const steps = record?.steps;
    if (
      record?.schemaVersion !== 1 ||
      typeof steps !== "object" ||
      steps === null ||
      Array.isArray(steps)
    )
      return unreadable("shape");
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
        return unreadable("shape");
      failures.push({
        step: step as Step,
        code: kept.code.slice(0, DETACHED_RUN_FAILURE_CODE_LENGTH),
        firstAt: kept.firstAt,
        lastAt: kept.lastAt,
        failures: kept.failures as number,
      });
    }
    return {
      status: "read",
      failures: failures.sort(
        (left, right) => this.steps.indexOf(left.step) - this.steps.indexOf(right.step),
      ),
    };
  }

  /**
   * Keeps how `step` ended in this run: `code` when it failed, or null when it succeeded, which
   * clears its failure. An unreadable record is replaced by this outcome alone, since what it held
   * cannot be kept. The file is replaced whole without a lock, so of two runs ending in the same
   * instant one outcome may be lost; the next run of the step records it again.
   */
  async keep(root: string, step: Step, code: string | null, now: Date): Promise<void> {
    const reading = await this.read(root);
    const earlier = reading.status === "read" ? reading.failures : [];
    const was = earlier.find((failure) => failure.step === step);
    if (code === null && was === undefined && reading.status === "read") return;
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
    await this.#write(root, steps);
  }

  /** Clears `steps`, every one by default, writing only when one was kept or none reads. */
  async clear(root: string, steps: readonly Step[] = this.steps): Promise<void> {
    const reading = await this.read(root);
    const kept = reading.status === "read" ? reading.failures : [];
    const left = kept.filter(({ step }) => !steps.includes(step));
    if (reading.status === "read" && left.length === kept.length) return;
    await this.#write(root, left);
  }

  #write(root: string, failures: readonly DetachedRunFailure<Step>[]): Promise<void> {
    return writePrivateJsonFile(resolve(root, this.file), {
      schemaVersion: 1,
      steps: Object.fromEntries(failures.map(({ step, ...failure }) => [step, failure])),
    });
  }
}
