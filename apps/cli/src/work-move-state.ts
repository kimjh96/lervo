// What the last move of old records left (ADR-0700): the owner's list reads it here, because the
// move runs in the resident process and the list in any.
import { dirname, resolve } from "node:path";

import type { WorkRecordsUnmovedAttentionItemV1 } from "@lervo/application-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import type { UnmovedWork } from "./work-move.js";

const MAX_FILE_BYTES = 256 * 1024;

export interface UnmovedSince extends UnmovedWork {
  readonly since: string;
}

export function workMoveStatePath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-move.json");
}

/** What has not moved, or null when the state is there and cannot be read. */
export async function readWorkMoveState(path: string): Promise<readonly UnmovedSince[] | null> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return [];
  const unmoved =
    file.status === "read" ? (file.value as { unmoved?: unknown } | null)?.unmoved : null;
  return Array.isArray(unmoved) ? (unmoved as UnmovedSince[]) : null;
}

/** Records what this start left; one that was there before keeps the time it began. */
export async function recordWorkMoveState(
  path: string,
  unmoved: readonly UnmovedWork[],
  now: string,
): Promise<void> {
  const before = (await readWorkMoveState(path)) ?? [];
  const since = (item: UnmovedWork): string =>
    before.find(
      ({ repositoryRoot, code }) => repositoryRoot === item.repositoryRoot && code === item.code,
    )?.since ?? now;
  await writePrivateJsonFile(path, {
    schemaVersion: 1,
    unmoved: unmoved.map((item) => ({ ...item, since: since(item) })),
  });
}

/** What has not moved is not known, so it never shows as nothing. */
const UNREADABLE: UnmovedSince = {
  repositoryRoot: null,
  code: "work_move_unreadable",
  waiting: null,
  since: "an unknown time",
};

/** One owner's item for each reason that old records of a repository, or of the host, wait. */
export function workMoveAttentionItems(
  unmoved: readonly UnmovedSince[] | null | undefined,
  repositoryRoot: string,
): WorkRecordsUnmovedAttentionItemV1[] {
  if (unmoved === undefined) return [];
  return (unmoved ?? [UNREADABLE])
    .filter((item) => item.repositoryRoot === null || item.repositoryRoot === repositoryRoot)
    .map(({ code, waiting, since }) => ({
      schemaVersion: 1,
      kind: "work_records_unmoved",
      itemId: `work_records_unmoved_${code}`,
      state: "lervo_debt",
      code,
      waiting,
      since,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        code === "work_arrivals_unreadable"
          ? `Lervo debt: the file of your messages on their way to agents could not be read, so a message from just before ${since} may have no record. It is kept beside the launch records as \`work-arrivals.json.unreadable.*\`; remove it once you have looked.`
          : `Lervo debt: ${waiting === null ? "old records have" : `${waiting} old ${waiting === 1 ? "record has" : "records have"}`} not become work records (${code}) since ${since}. They stay where they are, nobody acts on them, and the next start tries again.`,
    }));
}
