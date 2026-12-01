// The forge observations of event resume (ADR-0696 part 2): what Lervo sessions' `PostToolUse`
// hooks saw their own `gh` and `git push` calls do, and the reviews and comments the forge poll
// found. One file per host, beside the hosted launch records, shared by every session, because one
// agent's session can make the review that ends another agent's wait. A rebuildable cache that
// covers the time before `agent.commitment.resumed` is recorded; it holds no command or body text.
import { dirname, resolve } from "node:path";

import {
  parseForgeObservation,
  retainForgeObservations,
  type ForgeObservation,
} from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** 512 records of identifiers and times stay far below this. */
const MAX_FILE_BYTES = 1024 * 1024;

/** Where the observations live: beside the hosted launch records. */
export function forgeObservationsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "forge-observations.json");
}

/**
 * Every kept observation, oldest first: none when the file does not exist yet, and null when it
 * cannot be read or holds a record that is not one, which leaves review waits unchecked.
 */
export async function readForgeObservations(path: string): Promise<ForgeObservation[] | null> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return [];
  if (file.status !== "read") return null;
  const records = (file.value as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(records)) return null;
  const observations = records.map(parseForgeObservation);
  return observations.every((record) => record !== null) ? observations : null;
}

/**
 * Adds observations and rewrites the file to its bound under the file's lock. A file that cannot
 * be read is replaced: it is a cache, and the records it lost were never more than what the
 * resumed records and the next poll recover.
 */
export function recordForgeObservations(
  path: string,
  added: readonly ForgeObservation[],
  now = new Date(),
): Promise<void> {
  if (added.length === 0) return Promise.resolve();
  return withPrivateFileLock(path, async () => {
    const kept = (await readForgeObservations(path)) ?? [];
    await writePrivateJsonFile(path, {
      schemaVersion: 1,
      observations: retainForgeObservations(kept, added, now),
    });
  });
}
