// ADR-0728: what a hosted launch put in the session's system prompt, kept for the session's hooks.
// The launch passes its launch ID in the environment and leaves, keyed by the provider session and
// that ID, each rule it carried with the content hash written, and the instructions' digest. A hook
// uses the evidence only when its own environment names the same launch ID: a session someone
// reopens in a terminal with the provider's own resume has no launch ID and no block, so its hooks
// deliver as ADR-0719 says.
import { readdir, rm, lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import type { SessionBlockRule } from "./hosted-session-block.js";

/** The variable a hosted launch names itself with, as it names its agent with `LERVO_AGENT_ID`. */
export const LAUNCH_ID_VARIABLE = "LERVO_LAUNCH_ID";

const DIRECTORY = [".lervo", "state", "terminal-integration", "session-prompt"] as const;
const LAUNCH_ID = /^lch_[a-f0-9]{24}$/u;
const NAME = /^([a-f0-9]{32})\.(lch_[a-f0-9]{24})\.json$/u;
const MAXIMUM_BYTES = 256 * 1024;
/** Evidence a launch left this long ago belongs to a session that has not launched since. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** What one launch carried in the session's system prompt. */
export interface SessionPromptEvidence {
  readonly launchId: string;
  readonly at: string;
  readonly rules: readonly SessionBlockRule[];
  readonly instructionsDigest: string;
  /** The room guide's digest (ADR-0919); absent when the launch carried none. */
  readonly guideDigest?: string;
  /** The session the launch started, which names its settings file; absent in an older file. */
  readonly launchedSessionId?: string;
  /** The provider process that runs the launch, once a start of the session named it. */
  readonly process?: string;
  /**
   * Rules whose retirement the session was told in full; later answers name them in one line
   * until the next launch.
   */
  readonly told: readonly string[];
}

/** A new launch ID. */
export function newLaunchId(random: () => string): string {
  return `lch_${random()}`;
}

/** The launch ID the hook's environment names, or null. */
export function launchIdOf(environment: NodeJS.ProcessEnv): string | null {
  const value = environment[LAUNCH_ID_VARIABLE];
  return value !== undefined && LAUNCH_ID.test(value) ? value : null;
}

const sessionKey = (provider: string, providerSessionId: string) =>
  sha256(`${provider}\0${providerSessionId}`).slice("sha256:".length, "sha256:".length + 32);

function pathOf(input: {
  evidenceRoot: string;
  provider: string;
  providerSessionId: string;
  launchId: string;
}): string {
  return resolve(
    input.evidenceRoot,
    ...DIRECTORY,
    `${sessionKey(input.provider, input.providerSessionId)}.${input.launchId}.json`,
  );
}

/**
 * Keeps what the launch carried, and removes the evidence of the session's earlier launches and
 * of any launch older than the retention, so the directory holds about one file per session.
 */
export async function writeSessionPromptEvidence(input: {
  evidenceRoot: string;
  provider: string;
  providerSessionId: string;
  launchId: string;
  rules: readonly SessionBlockRule[];
  instructionsDigest: string;
  guideDigest?: string | null;
  now: Date;
}): Promise<void> {
  const directory = resolve(input.evidenceRoot, ...DIRECTORY);
  const key = sessionKey(input.provider, input.providerSessionId);
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    const match = NAME.exec(name);
    if (match === null || match[2] === input.launchId) continue;
    const path = resolve(directory, name);
    if (match[1] === key || (await olderThanRetention(path, input.now)))
      await rm(path, { force: true });
  }
  await writeEvidence(pathOf(input), {
    launchId: input.launchId,
    at: input.now.toISOString(),
    rules: input.rules,
    instructionsDigest: input.instructionsDigest,
    ...(input.guideDigest == null ? {} : { guideDigest: input.guideDigest }),
    launchedSessionId: input.providerSessionId,
    told: [],
  });
}

function writeEvidence(path: string, evidence: SessionPromptEvidence): Promise<void> {
  return writePrivateJsonFile(path, { schemaVersion: 1, ...evidence });
}

async function olderThanRetention(path: string, now: Date): Promise<boolean> {
  const stats = await lstat(path).catch(() => null);
  return stats !== null && now.getTime() - stats.mtimeMs > RETENTION_MS;
}

function evidenceOf(value: unknown, launchId: string): SessionPromptEvidence | null {
  const file = value as Record<string, unknown> | null;
  if (
    file?.schemaVersion !== 1 ||
    file.launchId !== launchId ||
    typeof file.at !== "string" ||
    typeof file.instructionsDigest !== "string" ||
    !Array.isArray(file.rules) ||
    !Array.isArray(file.told)
  )
    return null;
  const rules = file.rules.flatMap((rule: Record<string, unknown> | null) =>
    typeof rule?.ruleId === "string" && typeof rule.contentHash === "string"
      ? [{ ruleId: rule.ruleId, contentHash: rule.contentHash }]
      : [],
  );
  const told = file.told.filter((ruleId): ruleId is string => typeof ruleId === "string");
  return {
    launchId,
    at: file.at,
    rules,
    instructionsDigest: file.instructionsDigest,
    ...(typeof file.guideDigest === "string" ? { guideDigest: file.guideDigest } : {}),
    ...(typeof file.launchedSessionId === "string"
      ? { launchedSessionId: file.launchedSessionId }
      : {}),
    ...(typeof file.process === "string" ? { process: file.process } : {}),
    told,
  };
}

/**
 * The evidence of the launch the hook's environment names, or null: without a launch ID, for
 * another launch, or when the file does not read. Null means the hook delivers as ADR-0719 says.
 */
export async function readSessionPromptEvidence(input: {
  evidenceRoot: string;
  provider: string;
  providerSessionId: string;
  environment: NodeJS.ProcessEnv;
}): Promise<SessionPromptEvidence | null> {
  const launchId = launchIdOf(input.environment);
  if (launchId === null) return null;
  const file = await readPrivateJsonFile(pathOf({ ...input, launchId }), MAXIMUM_BYTES).catch(
    () => null,
  );
  return file?.status === "read" ? evidenceOf(file.value, launchId) : null;
}

/** A session start's hook, and the provider process it runs in. */
interface LaunchedStart {
  readonly evidenceRoot: string;
  readonly provider: string;
  readonly providerSessionId: string;
  readonly environment: NodeJS.ProcessEnv;
  /** The provider process, as the provider's reading names it (`sessionProcess`). */
  readonly process: string;
}

/** Notes in the evidence of the session's own launch which provider process runs it. */
export async function noteLaunchProcess(start: LaunchedStart): Promise<void> {
  const evidence = await readSessionPromptEvidence(start);
  if (evidence === null || evidence.process === start.process) return;
  await writeEvidence(pathOf({ ...start, launchId: evidence.launchId }), {
    ...evidence,
    process: start.process,
  });
}

/**
 * Gives the launch's evidence to the session that a clear started in the launch's process. The
 * provider then names a new session, while its system prompt, its environment, and its settings file
 * stay the launch's (Claude Code 2.1.358). A provider that an agent starts inherits the launch ID and
 * can clear too, but its system prompt holds none of the launch's rules: it is another process, so
 * it gets nothing. The new context was told of no retired rule. Every handler of the start may call
 * it at once, since each writes the same file whole. A failure to read or write rejects.
 */
export async function carryLaunchAcrossClear(start: LaunchedStart): Promise<void> {
  const launchId = launchIdOf(start.environment);
  if (launchId === null || (await readSessionPromptEvidence(start)) !== null) return;
  const directory = resolve(start.evidenceRoot, ...DIRECTORY);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const left = names.find((name) => NAME.exec(name)?.[2] === launchId);
  if (left === undefined) return;
  const file = await readPrivateJsonFile(resolve(directory, left), MAXIMUM_BYTES);
  const evidence = file.status === "read" ? evidenceOf(file.value, launchId) : null;
  if (evidence?.process !== start.process) return;
  await writeEvidence(pathOf({ ...start, launchId }), { ...evidence, told: [] });
}

/** What a start says when the launch's evidence could not be kept for it; the cause follows. */
export const LAUNCH_NOT_KEPT = {
  code: "launch_evidence_not_kept",
  text: "Lervo could not keep the launch's record for this session. After a clear it gets every owner rule again, also those its system prompt holds, and the count of rules to come may be wrong until its next launch.",
} as const;

/** Notes that the session was told in full that these rules no longer apply. */
export async function recordRetiredRulesTold(
  input: { evidenceRoot: string; provider: string; providerSessionId: string },
  evidence: SessionPromptEvidence,
  told: readonly string[],
): Promise<void> {
  if (told.every((ruleId) => evidence.told.includes(ruleId))) return;
  await writeEvidence(pathOf({ ...input, launchId: evidence.launchId }), {
    ...evidence,
    told: [...new Set([...evidence.told, ...told])].sort(),
  });
}
