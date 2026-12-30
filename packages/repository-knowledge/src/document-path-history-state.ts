/**
 * Every path the history of one commit ever held, as an earlier observation read it: private state
 * beside the suspicion store that the next reading rebuilds when it is gone or damaged (ADR-1152).
 */

import {
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  readSuspicionFile,
  writeSuspicionFile,
} from "./document-freshness-suspicion-files.js";

const STATE_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/path-history.json`;
const STATE_SCHEMA_VERSION = 1;
const COMMIT = /^[a-f0-9]{40,64}$/u;

export interface KeptPathHistory {
  /** `paths` holds each path that this commit or one before it added. */
  commit: string;
  paths: Set<string>;
}

/** The kept history, or null when there is none to go on from. */
export async function readPathHistory(root: string): Promise<KeptPathHistory | null> {
  const file = await readSuspicionFile(root, STATE_PATH);
  if (file.status !== "read") return null;
  const stored = file.value as {
    schemaVersion?: unknown;
    commit?: unknown;
    paths?: unknown;
  } | null;
  if (
    stored?.schemaVersion !== STATE_SCHEMA_VERSION ||
    typeof stored.commit !== "string" ||
    !COMMIT.test(stored.commit) ||
    !Array.isArray(stored.paths) ||
    !stored.paths.every((path): path is string => typeof path === "string")
  )
    return null;
  return { commit: stored.commit, paths: new Set(stored.paths) };
}

export async function writePathHistory(root: string, history: KeptPathHistory): Promise<void> {
  await writeSuspicionFile(root, STATE_PATH, {
    schemaVersion: STATE_SCHEMA_VERSION,
    commit: history.commit,
    paths: [...history.paths],
  });
}
