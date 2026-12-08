// ADR-0743, "A daily report per rule": what an enforcement point other than the turn judge did
// for a rule, kept host-private so the day's report counts it. One file per UTC day under the main
// checkout's Lervo state, which every linked worktree shares; each result is one appended line,
// so two writers in the same instant both keep theirs. A day's file is created by its first
// result, and creating it removes the files past the retention.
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
 * One result of a point for one rule. `refused`: the point stopped the action before it ran. It
 * holds no command text, title, or path; the provider session only as its sha256.
 */
export interface OwnerRulePointResult {
  at: string;
  ruleId: string;
  point: Exclude<KnowledgeRuleEnforcementPointKind, "turn_words">;
  outcome: "refused";
  /** The exact check text of the profile point that decided it. */
  check: string;
  provider: string;
  sessionDigest: string;
  agentId: string | null;
}

const POINTS = new Set<string>(KNOWLEDGE_RULE_ENFORCEMENT_POINTS.filter((p) => p !== "turn_words"));

function result(value: unknown): OwnerRulePointResult | null {
  const entry = value as Record<string, unknown> | null;
  if (
    typeof entry?.at !== "string" ||
    !Number.isFinite(Date.parse(entry.at)) ||
    typeof entry.ruleId !== "string" ||
    typeof entry.point !== "string" ||
    !POINTS.has(entry.point) ||
    entry.outcome !== "refused" ||
    typeof entry.check !== "string" ||
    typeof entry.provider !== "string" ||
    typeof entry.sessionDigest !== "string" ||
    (entry.agentId !== null && typeof entry.agentId !== "string")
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
  return { results, skipped };
}
