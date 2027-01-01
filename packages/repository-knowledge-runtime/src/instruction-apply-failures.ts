import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { readPrivateGoingOn } from "./instruction-capture-private-file.js";

const FAILURES_DIRECTORY = ".lervo/state/knowledge";
const FAILURES_FILE = "instruction-apply-failures.json";

/**
 * Private, rebuildable record of why stored owner rules were not applied yet. Before it existed,
 * every failure was swallowed as `deferred`, and two rules waited 7 and 18 days unseen.
 */
export const INSTRUCTION_APPLY_FAILURES_PATH = `${FAILURES_DIRECTORY}/${FAILURES_FILE}`;

export interface InstructionApplyFailure {
  /** The error's `code`, or `instruction_apply_failed` when it has none. */
  code: string;
  firstFailedAt: string;
  lastFailedAt: string;
  attempts: number;
  /**
   * #834: when the refusals because the owner-rule folder is full began, which an earlier failure
   * with another code does not move. It names the hold its learned-notice line reports.
   */
  capacityHoldSince?: string;
}

interface InstructionApplyFailureFile {
  schemaVersion: 1;
  failures: Record<string, InstructionApplyFailure>;
}

const MAXIMUM_FAILURES = 64;
const MAXIMUM_FAILURES_BYTES = 32 * 1024;
const CANDIDATE = /^kinstruction_[a-f0-9]{24}$/u;
const CODE = /^[a-z][a-z0-9_]{0,63}$/u;

/** A stable, path-free failure code for an apply error. */
export function instructionApplyFailureCode(error: unknown): string {
  const code =
    error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" && CODE.test(code) ? code : "instruction_apply_failed";
}

function isFailure(value: unknown): value is InstructionApplyFailure {
  const failure = value as Partial<InstructionApplyFailure> | null;
  return (
    typeof failure === "object" &&
    failure !== null &&
    typeof failure.code === "string" &&
    CODE.test(failure.code) &&
    Number.isSafeInteger(failure.attempts) &&
    Number.isFinite(Date.parse(failure.firstFailedAt ?? "")) &&
    Number.isFinite(Date.parse(failure.lastFailedAt ?? "")) &&
    (failure.capacityHoldSince === undefined ||
      Number.isFinite(Date.parse(failure.capacityHoldSince)))
  );
}

function isFailureFile(value: unknown): value is InstructionApplyFailureFile {
  const file = value as Partial<InstructionApplyFailureFile> | null;
  return (
    typeof file === "object" &&
    file !== null &&
    file.schemaVersion === 1 &&
    typeof file.failures === "object" &&
    file.failures !== null &&
    Object.entries(file.failures).every(([id, failure]) => CANDIDATE.test(id) && isFailure(failure))
  );
}

/**
 * The records, none when there is no file. They only explain a delay and every cycle reads them
 * before it applies rules, so a file that does not read is moved aside whole, where attention shows
 * it, instead of stopping the cycle or reading as none.
 */
export async function readInstructionApplyFailures(
  root: string,
): Promise<Map<string, InstructionApplyFailure>> {
  const file = (await readPrivateGoingOn(
    root,
    FAILURES_DIRECTORY,
    FAILURES_FILE,
    MAXIMUM_FAILURES_BYTES,
    isFailureFile,
  )) as InstructionApplyFailureFile | null;
  return new Map(Object.entries(file?.failures ?? {}));
}

/**
 * Replaces the records with this cycle's outcome: a failed candidate keeps its first failure time
 * and counts attempts, an applied or vanished candidate drops out. At most 64 records are kept.
 */
export async function writeInstructionApplyFailures(
  root: string,
  failures: ReadonlyMap<string, InstructionApplyFailure>,
): Promise<void> {
  let directory = resolve(root);
  for (const part of [".lervo", "state", "knowledge"]) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Instruction apply failure directory is invalid.");
  }
  const target = resolve(root, INSTRUCTION_APPLY_FAILURES_PATH);
  if (failures.size === 0) {
    await rm(target, { force: true });
    return;
  }
  const kept = [...failures]
    .sort(([, left], [, right]) => inOneOrder(right.lastFailedAt, left.lastFailedAt))
    .slice(0, MAXIMUM_FAILURES);
  const file: InstructionApplyFailureFile = {
    schemaVersion: 1,
    failures: Object.fromEntries(kept),
  };
  const temporary = resolve(directory, `.instruction-apply-failures-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(file)}\n`, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** The next record for a candidate that failed again. */
export function nextInstructionApplyFailure(
  previous: InstructionApplyFailure | undefined,
  code: string,
  at: string,
): InstructionApplyFailure {
  return {
    code,
    firstFailedAt: previous?.firstFailedAt ?? at,
    lastFailedAt: at,
    attempts: Math.min((previous?.attempts ?? 0) + 1, 1_000_000),
  };
}
