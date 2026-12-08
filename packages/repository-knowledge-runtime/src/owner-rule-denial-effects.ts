// ADR-0761, the after-the-fact audit of denied effects: each agent turn the judgment record names
// is read once, after it settles, through its provider's `turnToolResults`, and checked against
// the `tool_call` denials that were in force when each call ran. The evidence is a call that ran
// though the call-time check, read again the same way, refuses it; a review or comment URL a call
// printed; and an entry under a denied directory the file system shows changed while a call ran
// that the call's own evidence ties to it. A change nothing ties to a call is kept apart as
// unattributed. The forge is never read (ADR-0700). A turn the audit could not read whole is kept as such, so
// attention names it instead of passing it.
import { homedir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading, KnowledgeWrittenFile } from "@lervo/adapter-contract";
import {
  knowledgeRuleCallDenial,
  knowledgeRuleEffects,
  type KnowledgeRuleEffectChange,
  type KnowledgeRuleEffectMiss,
} from "@lervo/repository-knowledge";

import { addWrittenFiles, readCallForDenials } from "./denial-call-reading.js";
import { deniedDirectoryChanges, type DeniedDirectoryChanges } from "./denied-directory-changes.js";
import { followedPath } from "./followed-path.js";
import {
  readReportedRules,
  reportedRuleInForce,
  type ReportedRule,
  type ReportedRules,
} from "./owner-rule-day-report.js";
import { readTurnTranscript } from "./owner-rule-turn-evidence.js";
import {
  readTurnJudgmentRecord,
  TURN_JUDGMENT_STATE_ROOT,
  type TurnJudgmentEntry,
} from "./owner-rule-turn-judgments.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

export const DENIAL_EFFECTS_PATH = `${TURN_JUDGMENT_STATE_ROOT}/denial-effects.json`;
/** How long an audited turn is kept, and how far back a turn is still audited. */
export const DENIAL_EFFECTS_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;
/** How long after its entry last changed a turn is read, so a held turn's continuation is in it. */
export const DENIAL_EFFECTS_SETTLE_MS = 10 * 60 * 1000;
/** The most turns one cycle reads, oldest first; the rest wait for the next cycle. */
export const DENIAL_EFFECTS_TURNS_PER_CYCLE = 120;
/**
 * How long after one walk of the denied directories the next may start. While a `path` denial is
 * in force, a cycle audits only with a walk, so turns wait for it.
 */
export const DENIAL_EFFECTS_WALK_INTERVAL_MS = 30 * 60 * 1000;
const MAXIMUM_TURNS = 4000;
const MAXIMUM_MISSES_PER_TURN = 20;
const MAXIMUM_EFFECT_CHARACTERS = 300;
const MAXIMUM_FILE_BYTES = 8 * 1024 * 1024;

/**
 * How much of a turn the audit read: all of it, only its last part (its range was longer than a
 * judgment reads), or none, because the provider's transcript records no tool output Lervo reads
 * (`provider`) or the turn's transcript could not be read (`transcript`).
 */
export type DenialEffectCoverage = "whole" | "tail" | "none";

export interface DenialEffectTurn {
  turnKey: string;
  /** When the turn ended. */
  at: string;
  agentId: string;
  sessionDigest: string;
  provider: string;
  coverage: DenialEffectCoverage;
  unread?: "provider" | "transcript";
  /**
   * The `deny path` directories in force for the turn, as the check writes them, whose walk could
   * not read every entry: a change the walk missed there is not in `misses`.
   */
  pathsUnread?: string[];
  /**
   * The changes under a denied directory that fell while a call ran but that nothing of the call
   * ties to it, such as a fetch another process ran there; at most 20. Not misses: attention
   * counts the turns that have them, so a change no call can be shown to own is not passed.
   */
  unattributed?: DenialEffectMiss[];
  misses: DenialEffectMiss[];
}

/** One effect a denial in force refuses; `at` falls back to the turn's end when no call time. */
export interface DenialEffectMiss {
  ruleId: string;
  title: string;
  check: string;
  /** At most 300 characters. */
  effect: string;
  at: string;
}

export type DenialEffectRecord =
  | {
      status: "read";
      turns: DenialEffectTurn[];
      /** When the denied directories were last walked, or null before the first walk. */
      pathsWalkedAt: string | null;
    }
  | { status: "unreadable" };

export type OwnerRuleDenialEffectCycleResult =
  | { status: "audited"; turns: number; misses: number }
  | { status: "idle" }
  /** Turns are due under a `path` denial, and the last walk is too recent for the next. */
  | { status: "walk_waiting"; until: string }
  | { status: "judgments_unreadable" | "record_unreadable" };

/** One walk of a denied directory, from where it starts to the changes since a time. */
export type DeniedDirectoryWalk = (
  directory: string,
  since: number,
) => Promise<DeniedDirectoryChanges>;

const readings: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function turnOf(value: unknown): DenialEffectTurn | null {
  if (
    !isRecord(value) ||
    typeof value.turnKey !== "string" ||
    !Number.isFinite(Date.parse(String(value.at))) ||
    typeof value.agentId !== "string" ||
    typeof value.sessionDigest !== "string" ||
    !["whole", "tail", "none"].includes(String(value.coverage)) ||
    !Array.isArray(value.misses) ||
    (value.pathsUnread !== undefined && !Array.isArray(value.pathsUnread)) ||
    (value.unattributed !== undefined && !Array.isArray(value.unattributed))
  )
    return null;
  return value as unknown as DenialEffectTurn;
}

/** The audited turns of the last two days, oldest first; a missing record is empty. */
export async function readDenialEffects(root: string, now: Date): Promise<DenialEffectRecord> {
  const file = await readPrivateJsonFile(resolve(root, DENIAL_EFFECTS_PATH), MAXIMUM_FILE_BYTES);
  if (file.status === "absent") return { status: "read", turns: [], pathsWalkedAt: null };
  if (file.status === "invalid") return { status: "unreadable" };
  const value = file.value;
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.turns))
    return { status: "unreadable" };
  const walked = value.pathsWalkedAt;
  if (walked !== undefined && !Number.isFinite(Date.parse(String(walked))))
    return { status: "unreadable" };
  const turns = value.turns.map(turnOf);
  if (turns.includes(null)) return { status: "unreadable" };
  return {
    status: "read",
    turns: recent(turns as DenialEffectTurn[], now),
    pathsWalkedAt: walked === undefined ? null : String(walked),
  };
}

function recent(turns: readonly DenialEffectTurn[], now: Date): DenialEffectTurn[] {
  const from = now.getTime() - DENIAL_EFFECTS_RETENTION_MS;
  return turns.filter((turn) => Date.parse(turn.at) >= from).slice(-MAXIMUM_TURNS);
}

/** A rule in force with a `tool_call` denial, and when its current profile was decided. */
function denyingRules(rules: readonly ReportedRule[]): ReportedRule[] {
  return rules.filter(
    (rule) =>
      reportedRuleInForce(rule) &&
      (rule.enforcement?.points ?? []).some((point) => {
        if (point.point !== "tool_call") return false;
        const denial = knowledgeRuleCallDenial(point.check);
        return denial !== null && denial !== "invalid";
      }),
  );
}

/**
 * The agent turns due for the audit: ended within the last two days, settled, and not audited
 * yet. A session no launch record names is the owner's or unmanaged, and its calls are never
 * refused, so it is not audited (ADR-0743). A `pending` entry is never settled: it reads as
 * `unchecked` once a minute old (`TURN_JUDGMENT_PENDING_MS`), well within the settle time.
 */
function dueTurns(
  entries: readonly TurnJudgmentEntry[],
  audited: ReadonlySet<string>,
  now: Date,
): (TurnJudgmentEntry & { agentId: string })[] {
  const from = now.getTime() - DENIAL_EFFECTS_RETENTION_MS;
  const settled = now.getTime() - DENIAL_EFFECTS_SETTLE_MS;
  return entries
    .filter(
      (entry): entry is TurnJudgmentEntry & { agentId: string } =>
        entry.agentId !== null &&
        !audited.has(entry.turnKey) &&
        Date.parse(entry.at) >= from &&
        Date.parse(entry.updatedAt) <= settled,
    )
    .slice(0, DENIAL_EFFECTS_TURNS_PER_CYCLE);
}

/** The rules whose denial was in force at `at`: decided no later than it. */
function inForceAt(rules: readonly ReportedRule[], at: string): ReportedRule[] {
  const time = Date.parse(at);
  return rules.filter((rule) => Date.parse(rule.enforcement?.decidedAt ?? "") <= time);
}

/** The directories the `path` denials of `rules` name, as the check writes them. */
function deniedDirectories(rules: readonly ReportedRule[]): string[] {
  const directories = new Set<string>();
  for (const rule of rules)
    for (const point of rule.enforcement?.points ?? []) {
      if (point.point !== "tool_call") continue;
      const denial = knowledgeRuleCallDenial(point.check);
      if (denial !== null && denial !== "invalid" && denial.name === "path")
        directories.add(denial.under);
    }
  return [...directories];
}

/** What the walks found under each denied directory, and which of them were not read whole. */
interface DirectoryWalks {
  changes: ReadonlyMap<string, readonly KnowledgeRuleEffectChange[]>;
  partial: ReadonlySet<string>;
}

/**
 * Walks each denied directory once for the changes of the last two days: where it is once its
 * links are followed, with `~` as the check reads it. A walk that throws is a walk not read whole.
 */
async function walkDirectories(
  directories: readonly string[],
  home: string,
  now: Date,
  walk: DeniedDirectoryWalk,
): Promise<DirectoryWalks> {
  const changes = new Map<string, readonly KnowledgeRuleEffectChange[]>();
  const partial = new Set<string>();
  const since = now.getTime() - DENIAL_EFFECTS_RETENTION_MS;
  for (const under of directories) {
    const written = under === "~" ? home : under.replace(/^~(?=\/)/u, home);
    const walked = await walk(followedPath(written), since).catch((): DeniedDirectoryChanges => ({
      changes: [],
      complete: false,
    }));
    changes.set(under, walked.changes);
    if (!walked.complete) partial.add(under);
  }
  return { changes, partial };
}

async function auditTurn(
  entry: TurnJudgmentEntry & { agentId: string },
  rules: readonly ReportedRule[],
  root: string,
  home: string,
  reading: KnowledgeDeliveryReading | undefined,
  walks: DirectoryWalks,
): Promise<DenialEffectTurn> {
  const turn = {
    turnKey: entry.turnKey,
    at: entry.at,
    agentId: entry.agentId,
    sessionDigest: entry.sessionDigest,
    provider: entry.provider,
  };
  const results = reading?.turnToolResults;
  if (reading === undefined || results === undefined)
    return { ...turn, coverage: "none", unread: "provider", misses: [] };
  const range = entry.transcript;
  const transcript =
    range === null ? null : await readTurnTranscript(range.path, range.start, range.end);
  if (transcript === null) return { ...turn, coverage: "none", unread: "transcript", misses: [] };
  const misses: DenialEffectMiss[] = [];
  const unattributed: DenialEffectMiss[] = [];
  const kept = (miss: KnowledgeRuleEffectMiss): DenialEffectMiss => ({
    ruleId: miss.ruleId,
    title: miss.title ?? "",
    check: miss.check,
    effect: miss.effect.slice(0, MAXIMUM_EFFECT_CHARACTERS),
    at: miss.at ?? entry.at,
  });
  const where = { home, realPath: followedPath, changes: walks.changes };
  const written: KnowledgeWrittenFile[] = [];
  for (const result of results.call(reading, transcript.lines)) {
    // Read as the pre-tool hook read it before it ran, so the check finds what it would refuse,
    // and with what the turn's earlier calls wrote, which a script this call runs may be.
    const { facts, readsGitHubOnly } = readCallForDenials(
      reading,
      result.toolName,
      result.input,
      result.workingDirectory ?? root,
      home,
      written,
    );
    if (result.ran) addWrittenFiles(reading, result.toolName, result.input, written);
    // A call the transcript gives no time is checked against the rules in force when the turn ended.
    const inForce = inForceAt(rules, result.calledAt ?? result.answeredAt ?? entry.at);
    const found = knowledgeRuleEffects(inForce, [{ ...result, facts, readsGitHubOnly }], where);
    misses.push(...found.misses.map(kept));
    unattributed.push(...found.unattributed.map(kept));
  }
  const pathsUnread = deniedDirectories(inForceAt(rules, entry.at)).filter((under) =>
    walks.partial.has(under),
  );
  return {
    ...turn,
    coverage: transcript.earlierNotRead ? "tail" : "whole",
    ...(pathsUnread.length === 0 ? {} : { pathsUnread }),
    ...(unattributed.length === 0
      ? {}
      : { unattributed: unattributed.slice(0, MAXIMUM_MISSES_PER_TURN) }),
    misses: misses.slice(0, MAXIMUM_MISSES_PER_TURN),
  };
}

/**
 * One audit cycle: reads the due agent turns and records what each did that a denial in force
 * should have refused. No provider call and no forge read; it runs on every host's resident.
 * While a `path` denial is in force, it audits only in a cycle that walks the denied directories,
 * at most once each half hour, since a walk of a large directory takes seconds.
 */
export async function runOwnerRuleDenialEffectCycle(input: {
  root: string;
  now: Date;
  rules?: () => Promise<ReportedRules>;
  readings?: ReadonlyMap<string, KnowledgeDeliveryReading>;
  home?: string;
  walk?: DeniedDirectoryWalk;
}): Promise<OwnerRuleDenialEffectCycleResult> {
  const record = await readDenialEffects(input.root, input.now);
  if (record.status === "unreadable") return { status: "record_unreadable" };
  const judgments = await readTurnJudgmentRecord(input.root, input.now);
  if (judgments.status === "unreadable") return { status: "judgments_unreadable" };
  const due = dueTurns(
    judgments.entries,
    new Set(record.turns.map((turn) => turn.turnKey)),
    input.now,
  );
  if (due.length === 0) return { status: "idle" };
  const rules = denyingRules(
    (await (input.rules ?? (() => readReportedRules(input.root)))()).rules,
  );
  const directories = deniedDirectories(rules);
  const next =
    record.pathsWalkedAt === null
      ? -Infinity
      : Date.parse(record.pathsWalkedAt) + DENIAL_EFFECTS_WALK_INTERVAL_MS;
  if (directories.length > 0 && input.now.getTime() < next)
    return { status: "walk_waiting", until: new Date(next).toISOString() };
  const home = input.home ?? homedir();
  const walks = await walkDirectories(
    directories,
    home,
    input.now,
    input.walk ?? deniedDirectoryChanges,
  );
  const audited: DenialEffectTurn[] = [];
  for (const entry of due)
    audited.push(
      await auditTurn(
        entry,
        rules,
        input.root,
        home,
        (input.readings ?? readings).get(entry.provider),
        walks,
      ),
    );
  const walkedAt = directories.length > 0 ? input.now.toISOString() : record.pathsWalkedAt;
  await writePrivateJsonFile(resolve(input.root, DENIAL_EFFECTS_PATH), {
    schemaVersion: 1,
    ...(walkedAt === null ? {} : { pathsWalkedAt: walkedAt }),
    turns: recent([...record.turns, ...audited], input.now),
  });
  return {
    status: "audited",
    turns: audited.length,
    misses: audited.reduce((sum, turn) => sum + turn.misses.length, 0),
  };
}
