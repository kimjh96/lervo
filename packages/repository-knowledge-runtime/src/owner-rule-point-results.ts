// ADR-0743, "A daily report per rule": what an enforcement point other than the turn judge did
// for a rule, kept host-private so the day's report counts it: a refusal, an action a denial let
// pass, a review verdict that names the rule, or a CI job a `ci` point names. One file per UTC day
// under the main checkout's Lervo state, which every linked worktree shares; each result is one
// appended line, so two writers in the same instant both keep theirs. A day's file is created by
// its first result, and creating it removes the files past the retention.
import { appendFile, chmod, lstat, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  KNOWLEDGE_RULE_ENFORCEMENT_POINTS,
  type KnowledgeRuleEnforcementPointKind,
} from "@lervo/repository-knowledge";

import { ensurePrivateDirectory } from "./private-state-file.js";

export const OWNER_RULE_POINT_RESULTS_DIRECTORY = ".lervo/state/knowledge/rule-point-results";
/** Days of results kept: the resident writes yesterday's report, so a late run still reads it. */
export const OWNER_RULE_POINT_RESULT_RETENTION_DAYS = 8;
/** A day's file past this many bytes is read as unreadable rather than counted in part. */
const MAXIMUM_DAY_BYTES = 4 * 1024 * 1024;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/u;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What a point did for a rule: `refused`, it stopped the action before it ran; `kept`, it checked
 * the action and let it pass; `violated`, it found the rule broken, as a `problem` verdict that
 * names the rule or a failed CI job does; `untouched`, a reviewer found nothing in the change that
 * is the rule's subject; `unknown`, a reviewer could not tell, and `reason` says why (ADR-0890).
 */
export const OWNER_RULE_POINT_OUTCOMES = [
  "refused",
  "kept",
  "violated",
  "untouched",
  "unknown",
] as const;
export type OwnerRulePointOutcome = (typeof OWNER_RULE_POINT_OUTCOMES)[number];

/** The longest subject a result keeps. */
const MAXIMUM_SUBJECT_CHARACTERS = 200;
/** The longest evidence a result keeps; the writer refuses a longer one. */
export const OWNER_RULE_EVIDENCE_MAXIMUM_CHARACTERS = 1_000;
/** The longest reason an `unknown` result keeps; the writer refuses a longer one. */
export const OWNER_RULE_UNKNOWN_REASON_MAXIMUM_CHARACTERS = 300;

/**
 * One result of a point for one rule. It holds no command text or title, and no path but a review's
 * evidence and what its reason says; the provider session only as its sha256. A result Lervo reads from outside a session,
 * such as a CI job, has an empty provider and session.
 */
export interface OwnerRulePointResult {
  at: string;
  ruleId: string;
  point: Exclude<KnowledgeRuleEnforcementPointKind, "turn_words">;
  outcome: OwnerRulePointOutcome;
  /** The exact check text of the profile point that decided it. */
  check: string;
  provider: string;
  sessionDigest: string;
  agentId: string | null;
  /**
   * What was checked, when the same thing can be read twice: `work:<item ID>@<commit or none>`
   * for a review verdict, `ci:<run ID>/<job ID>` for a CI job. A reader counts one result per rule, point, and
   * subject, the last one written.
   */
  subject?: string;
  /** The line a review verdict rests on, as `<repository path>:<line>` at its commit (ADR-0890). */
  evidence?: string;
  /** Why a reviewer could not tell, in the reviewer's words; only on `unknown` (ADR-0890). */
  reason?: string;
}

const POINTS = new Set<string>(KNOWLEDGE_RULE_ENFORCEMENT_POINTS.filter((p) => p !== "turn_words"));
const OUTCOMES = new Set<string>(OWNER_RULE_POINT_OUTCOMES);

const optionalText = (value: unknown, maximum: number): boolean =>
  value === undefined || (typeof value === "string" && value !== "" && value.length <= maximum);

function result(value: unknown): OwnerRulePointResult | null {
  const entry = value as Record<string, unknown> | null;
  if (
    typeof entry?.at !== "string" ||
    !Number.isFinite(Date.parse(entry.at)) ||
    typeof entry.ruleId !== "string" ||
    typeof entry.point !== "string" ||
    !POINTS.has(entry.point) ||
    !OUTCOMES.has(entry.outcome as string) ||
    typeof entry.check !== "string" ||
    typeof entry.provider !== "string" ||
    typeof entry.sessionDigest !== "string" ||
    (entry.agentId !== null && typeof entry.agentId !== "string") ||
    !optionalText(entry.subject, MAXIMUM_SUBJECT_CHARACTERS) ||
    !optionalText(entry.evidence, OWNER_RULE_EVIDENCE_MAXIMUM_CHARACTERS) ||
    !optionalText(entry.reason, OWNER_RULE_UNKNOWN_REASON_MAXIMUM_CHARACTERS) ||
    (entry.outcome === "unknown") !== (entry.reason !== undefined)
  )
    return null;
  return entry as unknown as OwnerRulePointResult;
}

const directoryOf = (root: string) => resolve(root, OWNER_RULE_POINT_RESULTS_DIRECTORY);

/** Removes the day files older than the retention, keeping any other file it finds. */
async function prune(directory: string, day: string): Promise<void> {
  const oldest =
    Date.parse(`${day}T00:00:00.000Z`) - OWNER_RULE_POINT_RESULT_RETENTION_DAYS * DAY_MS;
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    const named = DAY_FILE.exec(name);
    if (named !== null && Date.parse(`${named[1]}T00:00:00.000Z`) < oldest)
      await rm(resolve(directory, name), { force: true });
  }
}

/** Appends one result to its UTC day's file, owner-only, removing expired days on a new day. */
export async function recordOwnerRulePointResult(
  root: string,
  entry: OwnerRulePointResult,
): Promise<void> {
  const directory = directoryOf(root);
  await ensurePrivateDirectory(directory);
  const day = entry.at.slice(0, 10);
  const file = resolve(directory, `${day}.jsonl`);
  const existed = await lstat(file).then(
    (stat) => {
      if (!stat.isFile())
        throw Object.assign(new Error("A rule point result file is not a file."), {
          code: "private_state_file_invalid",
        });
      return true;
    },
    () => false,
  );
  await appendFile(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  if (!existed) {
    await chmod(file, 0o600);
    await prune(directory, day);
  }
}

/**
 * The results with one per rule, point, and subject, the last written, in the order written. A
 * changed verdict on the same work, or a CI job read again by a later cycle, counts once.
 */
function lastPerSubject(results: readonly OwnerRulePointResult[]): OwnerRulePointResult[] {
  const last = new Map<string, number>();
  results.forEach((entry, index) => {
    if (entry.subject !== undefined)
      last.set(JSON.stringify([entry.ruleId, entry.point, entry.subject]), index);
  });
  return results.filter(
    (entry, index) =>
      entry.subject === undefined ||
      last.get(JSON.stringify([entry.ruleId, entry.point, entry.subject])) === index,
  );
}

/**
 * A UTC day's results, or `unreadable` when the day's file exists and cannot be read whole, so a
 * report never shows a count it did not see. A line that does not read is skipped and counted.
 */
export async function readOwnerRulePointResults(
  root: string,
  day: string,
): Promise<{ results: OwnerRulePointResult[]; skipped: number } | "unreadable"> {
  const file = resolve(directoryOf(root), `${day}.jsonl`);
  let text: string;
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > MAXIMUM_DAY_BYTES) return "unreadable";
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { results: [], skipped: 0 };
    return "unreadable";
  }
  const results: OwnerRulePointResult[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    let parsed: OwnerRulePointResult | null;
    try {
      parsed = result(JSON.parse(line));
    } catch {
      parsed = null;
    }
    if (parsed === null || parsed.at.slice(0, 10) !== day) skipped += 1;
    else results.push(parsed);
  }
  return { results: lastPerSubject(results), skipped };
}
