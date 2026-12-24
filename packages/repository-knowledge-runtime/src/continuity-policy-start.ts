import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

const START_FILE_PREFIX = "knowledge-continuity-start.";
const MAXIMUM_START_BYTES = 8 * 1024;

/** A policy Lervo adopted by itself and has not told anyone about yet (ADR-0939). */
export interface UntoldContinuityStart {
  /** The checkout whose command adopted it; null when the record cannot be read. */
  startedIn: string | null;
}

/** One record per policy, so two runs that race to adopt never share one. */
const startPath = (policyPath: string, policyId: string): string =>
  resolve(dirname(policyPath), `${START_FILE_PREFIX}${policyId}.json`);

/** Written before the policy, so a run cut after the policy write leaves the start to be told. */
export function recordContinuityStart(
  policyPath: string,
  policyId: string,
  startedIn: string,
): Promise<void> {
  return writePrivateJsonFile(startPath(policyPath, policyId), { schemaVersion: 1, startedIn });
}

/** The start still to be told for this policy, or null. A record it cannot read is still one. */
export async function readUntoldContinuityStart(
  policyPath: string,
  policyId: string,
): Promise<UntoldContinuityStart | null> {
  const file = await readPrivateJsonFile(startPath(policyPath, policyId), MAXIMUM_START_BYTES);
  if (file.status === "absent") return null;
  const startedIn =
    file.status === "read" ? (file.value as { startedIn?: unknown } | null)?.startedIn : null;
  return { startedIn: typeof startedIn === "string" ? startedIn : null };
}

/** Forgets the record: the start was told, or this policy was never the host's. */
export function settleContinuityStart(policyPath: string, policyId: string): Promise<void> {
  return rm(startPath(policyPath, policyId), { force: true });
}
