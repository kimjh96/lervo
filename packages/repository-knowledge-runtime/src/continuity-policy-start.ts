import { randomUUID } from "node:crypto";
import { readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { ensurePrivateDirectory, readPrivateJsonFile } from "./private-state-file.js";

/** Everything a start writes beside the policy begins with this, so a cut run's part is found. */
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

/** Where one run writes the policy before the policy appears whole at its own path. */
export const continuityPolicyDraftPath = (policyPath: string, policyId: string): string =>
  resolve(dirname(policyPath), `${START_FILE_PREFIX}${policyId}.${randomUUID()}.policy`);

/**
 * Written before the policy, so a run cut after the policy write leaves the start to be told. It is
 * written in place: a run cut inside this write has no policy yet, so nobody reads the part.
 */
export async function recordContinuityStart(
  policyPath: string,
  policyId: string,
  startedIn: string,
): Promise<void> {
  const path = startPath(policyPath, policyId);
  await ensurePrivateDirectory(dirname(path));
  await writeFile(path, `${JSON.stringify({ schemaVersion: 1, startedIn }, null, 2)}\n`, {
    mode: 0o600,
  });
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

/** Forgets the record of a run whose policy did not become the host's. */
export function withdrawContinuityStart(policyPath: string, policyId: string): Promise<void> {
  return rm(startPath(policyPath, policyId), { force: true });
}

/**
 * Forgets every start on this host, once the policy in force has none left to tell. The policy file
 * exists then, so any other start belongs to a policy that can no longer be adopted: a run was cut
 * before it wrote that policy, or is about to find this one.
 */
export async function settleContinuityStarts(policyPath: string): Promise<void> {
  const directory = dirname(policyPath);
  const left = (await readdir(directory)).filter((name) => name.startsWith(START_FILE_PREFIX));
  await Promise.all(left.map((name) => rm(resolve(directory, name), { force: true })));
}
