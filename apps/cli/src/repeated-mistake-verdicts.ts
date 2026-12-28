// ADR-1060: the judge's verdict on each correction, kept so that a correction is judged once and
// still counts after the words it was judged on expired. Private host state in the repository's
// Lervo state; it holds the judge's one sentence on the mistake, never the words themselves.
import { resolve } from "node:path";

import {
  REPEATED_MISTAKE_VERDICTS,
  type RepeatedMistakeVerdict,
} from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { withPrivateFileLock } from "./private-file-lock.js";
import type { TurnJudgmentJudge } from "./turn-judgment-ask.js";

const VERDICTS_FILE = ".lervo/state/knowledge/repeated-mistakes.json";
/** How long a verdict stays after its correction: longer than any window the report compares. */
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** The newest verdicts the file keeps, and the most bytes that many can take. */
const MAXIMUM_VERDICTS = 8_000;
const MAXIMUM_BYTES = 16 * 1024 * 1024;
/** The version of the file's form; a file of another version does not read. */
const FILE_VERSION = 1;

/** Who judged with which question; verdicts of two askings are never counted together. */
export interface RepeatedMistakeAsking {
  readonly judge: TurnJudgmentJudge;
  readonly questionVersion: number;
}

export interface KeptRepeatedMistake extends RepeatedMistakeAsking {
  readonly correctionId: string;
  readonly correctedAt: string;
  readonly judgedAt: string;
  readonly verdict: RepeatedMistakeVerdict["verdict"];
  /** The earlier corrections that show the mistake, and the mistake; for `repeats` and `same_change`. */
  readonly earlierIds: readonly string[];
  readonly mistake: string | null;
}

const invalid = () =>
  Object.assign(
    new Error(
      `The kept verdicts on repeated mistakes do not read: ${VERDICTS_FILE}. Move the file away and judge again.`,
    ),
    { code: "repeated_mistake_verdicts_invalid" },
  );

function isKept(value: unknown): value is KeptRepeatedMistake {
  const entry = value as Record<string, unknown> | null;
  const judge = entry?.judge as Record<string, unknown> | null | undefined;
  return (
    typeof entry?.correctionId === "string" &&
    typeof entry.correctedAt === "string" &&
    !Number.isNaN(Date.parse(entry.correctedAt)) &&
    typeof entry.judgedAt === "string" &&
    REPEATED_MISTAKE_VERDICTS.some((verdict) => verdict === entry.verdict) &&
    typeof judge?.provider === "string" &&
    (judge.model === null || typeof judge.model === "string") &&
    Number.isInteger(entry.questionVersion) &&
    Array.isArray(entry.earlierIds) &&
    (entry.mistake === null || typeof entry.mistake === "string")
  );
}

/** Every kept verdict; none when nothing was judged yet. Throws when the file does not read. */
async function readAll(root: string): Promise<KeptRepeatedMistake[]> {
  const file = await readPrivateJsonFile(resolve(root, VERDICTS_FILE), MAXIMUM_BYTES);
  if (file.status === "absent") return [];
  const { schemaVersion, verdicts } = (file.status === "read" ? (file.value ?? {}) : {}) as Record<
    string,
    unknown
  >;
  if (schemaVersion !== FILE_VERSION || !Array.isArray(verdicts) || !verdicts.every(isKept))
    throw invalid();
  return verdicts;
}

const askedAlike = (one: RepeatedMistakeAsking, other: RepeatedMistakeAsking) =>
  one.questionVersion === other.questionVersion &&
  one.judge.provider === other.judge.provider &&
  one.judge.model === other.judge.model;

/** The verdicts this asking gave, by correction. */
export async function readRepeatedMistakeVerdicts(
  root: string,
  asking: RepeatedMistakeAsking,
): Promise<ReadonlyMap<string, RepeatedMistakeVerdict["verdict"]>> {
  return new Map(
    (await readAll(root))
      .filter((entry) => askedAlike(entry, asking))
      .map(({ correctionId, verdict }) => [correctionId, verdict]),
  );
}

/** Adds `verdicts`, each in place of an earlier one of the same asking on the same correction. */
export async function keepRepeatedMistakeVerdicts(
  root: string,
  verdicts: readonly KeptRepeatedMistake[],
  now: Date,
): Promise<void> {
  if (verdicts.length === 0) return;
  const path = resolve(root, VERDICTS_FILE);
  await withPrivateFileLock(path, async () => {
    const earlier = (await readAll(root)).filter(
      (entry) =>
        now.getTime() - Date.parse(entry.correctedAt) <= RETENTION_MS &&
        !verdicts.some(
          (added) => added.correctionId === entry.correctionId && askedAlike(added, entry),
        ),
    );
    await writePrivateJsonFile(path, {
      schemaVersion: FILE_VERSION,
      verdicts: [...earlier, ...verdicts]
        .sort((one, other) => Date.parse(one.correctedAt) - Date.parse(other.correctedAt))
        .slice(-MAXIMUM_VERDICTS),
    });
  });
}
