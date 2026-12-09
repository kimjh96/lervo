// ADR-0744, "A line check at the next tool call", for the rules that fix the conversation
// language: a break of one is counted and never held at `Stop` (ADR-0770), so for an agent that
// broke one in two turns of the last day the next tool call is where a break is put right. The
// tool hook never waits for a judgment: it denies the call for a finding a finished check left,
// once, and otherwise starts a detached check of the words written since the last one.
import { randomUUID } from "node:crypto";
import { lstat, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  ownerRuleRepeats,
  readTurnJudgmentRecord,
  readTurnLineChecks,
  TURN_JUDGMENT_RECORD_PATH,
  updateTurnLineChecks,
  type OwnerRuleRepeat,
  type TurnLineCheck,
  type TurnLineCheckViolation,
} from "@lervo/repository-knowledge-runtime";

import { launchDetachedKnowledgeWorker } from "./detached-knowledge-worker.js";
import { lookUpSessionAgent } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { countedOnlyRuleIds } from "./turn-judgment-rules.js";

/** The hook-runtime argument a detached line check runs under. */
export const TURN_LINE_CHECK_COMMAND = "line-check";
/** How long the tool hook's part of a line check may take, of its 3-second budget. */
export const TURN_LINE_CHECK_HOOK_BUDGET_MS = 1_000;
/** A finding older than this denies nothing; the turn judgment counts it. */
export const TURN_LINE_CHECK_DENY_WITHIN_MS = 30 * 60_000;
/** How long a tool hook waits for the record's lock. */
const LOCK_WAIT_MS = 300;
/** How long the agents' repeats are reused while the judgment record is unchanged. */
const REPEATS_REUSED_MS = 5 * 60_000;

export interface TurnLineCheckToolInput {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptPath?: string;
  /**
   * Whether the hook still waits for this answer. A denial is marked only while it does, and a
   * mark written after it stopped is taken back, so a finding never reads as denied for a call
   * that ran (absent: always).
   */
  waiting?: () => boolean;
}

export interface TurnLineCheckToolPorts {
  agent(provider: TerminalIntegrationProvider, providerSessionId: string): Promise<string | null>;
  /** The agent's rules at step 2 or higher that fix the conversation language. */
  armedRules(input: TurnLineCheckToolInput, agentId: string, now: Date): Promise<string[]>;
  read: typeof readTurnLineChecks;
  update: typeof updateTurnLineChecks;
  transcriptEnd(path: string): Promise<number | null>;
  /** Starts the detached check; false when it could not start. */
  launch(root: string, args: readonly string[]): Promise<boolean>;
  now(): Date;
}

const quoted = (violations: readonly TurnLineCheckViolation[]) =>
  violations.map((violation) => `${violation.ruleId}: "${violation.quote}"`).join("; ");

/**
 * Why the call is denied. The line was shown before any hook could act, so it stays as written;
 * the denial asks only that the lines after it keep the rule (ADR-0770, pli_175444bb).
 */
export function turnLineCheckDenial(violations: readonly TurnLineCheckViolation[]): string {
  return `Lervo (ADR-0744) denied this call: a line check confirmed that your words broke an owner rule you already broke in two turns today. ${quoted(violations)}. That line is already shown and stays as written, so leave it as it is. Keep the rule in every line from here on. Then run this call again; it will not be denied for the same line.`;
}

/** The session's findings no call was denied for yet, oldest first. */
function undenied(checks: readonly TurnLineCheck[], sessionDigest: string, now: Date) {
  return checks.filter(
    (check) =>
      check.sessionDigest === sessionDigest &&
      check.status === "judged" &&
      check.violations.length > 0 &&
      check.deniedAt === undefined &&
      now.getTime() - Date.parse(check.updatedAt) <= TURN_LINE_CHECK_DENY_WITHIN_MS,
  );
}

/**
 * The tool hook's part: the reason that denies this call, or null. A finding is marked denied
 * while the hook still waits, and the denial is answered only when the hook still waits after the
 * mark is written; a mark the hook stopped waiting for is taken back. A finding the record could
 * not mark, or whose mark was taken back, denies the next call instead. Otherwise, for an agent
 * with an armed rule and words written since the last check, a check starts and the call runs.
 * Never throws.
 */
export async function turnLineCheckBeforeTool(
  input: TurnLineCheckToolInput,
  ports: TurnLineCheckToolPorts = defaultTurnLineCheckToolPorts,
): Promise<string | null> {
  try {
    return await checkBeforeTool(input, ports);
  } catch {
    return null;
  }
}

/**
 * The tool hook's line check within its own second, beside the knowledge delivery: past it, the
 * call runs and the work is reported abandoned as `line_check`. The deadline's rejection and the
 * handler that stops the wait run in one microtask drain, before the abandoned work's next I/O
 * callback, so the work sees `waiting()` false from its next step on. Never throws.
 */
export function turnLineCheckWithinHook(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptPath: string | undefined;
}): Promise<string | null> {
  let waiting = true;
  return withinTerminalDeadline(
    performance.now() + TURN_LINE_CHECK_HOOK_BUDGET_MS,
    "line_check",
    async () => {
      const { evidenceRoot, executionRoot } = await resolveTerminalRoots(input.workingDirectory);
      return turnLineCheckBeforeTool({
        evidenceRoot,
        executionRoot,
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
        waiting: () => waiting,
      });
    },
  ).catch(() => {
    waiting = false;
    return null;
  });
}

async function checkBeforeTool(
  input: TurnLineCheckToolInput,
  ports: TurnLineCheckToolPorts,
): Promise<string | null> {
  const agentId = await ports.agent(input.provider, input.providerSessionId);
  if (agentId === null) return null;
  const now = ports.now();
  const sessionDigest = sha256(input.providerSessionId);
  const record = await ports.read(input.evidenceRoot, now);
  if (record.status === "unreadable") return null;
  const waiting = input.waiting ?? (() => true);
  if (undenied(record.checks, sessionDigest, now).length > 0) {
    const at = now.toISOString();
    const denied = await ports.update(
      input.evidenceRoot,
      (checks) => {
        if (!waiting()) return { checks, result: [] };
        const found = new Set(undenied(checks, sessionDigest, now).map((check) => check.checkId));
        return {
          checks: checks.map((check) =>
            found.has(check.checkId) ? { ...check, deniedAt: at } : check,
          ),
          result: checks.filter((check) => found.has(check.checkId)),
        };
      },
      { now, waitMs: LOCK_WAIT_MS },
    );
    if (denied.length > 0) {
      if (waiting()) return turnLineCheckDenial(denied.flatMap((check) => check.violations));
      // The hook stopped waiting while the mark was written, so the call runs undenied and the
      // next one owes the denial (pli_7730261268d655cce8d80761).
      await unmarkDenied(input.evidenceRoot, ports, denied, now);
      return null;
    }
  }
  await startLineCheck(input, ports, agentId, sessionDigest, record.checks, now);
  return null;
}

/**
 * Takes back the marks this hook wrote on `denied`, and only those: another hook's mark on another
 * finding stays, even one written at the same instant. No other hook marks a finding already
 * marked, and only this takes a mark back, so each of `denied` still holds this hook's mark.
 */
async function unmarkDenied(
  evidenceRoot: string,
  ports: TurnLineCheckToolPorts,
  denied: readonly TurnLineCheck[],
  now: Date,
): Promise<void> {
  const ids = new Set(denied.map((check) => check.checkId));
  await ports.update(
    evidenceRoot,
    (checks) => ({
      checks: checks.map((check) => {
        if (!ids.has(check.checkId)) return check;
        const { deniedAt: _taken, ...unmarked } = check;
        return unmarked;
      }),
      result: undefined,
    }),
    { now, waitMs: LOCK_WAIT_MS },
  );
}

async function startLineCheck(
  input: TurnLineCheckToolInput,
  ports: TurnLineCheckToolPorts,
  agentId: string,
  sessionDigest: string,
  checks: readonly TurnLineCheck[],
  now: Date,
): Promise<void> {
  const own = checks.filter((check) => check.sessionDigest === sessionDigest);
  if (input.transcriptPath === undefined || own.some((check) => check.status === "running")) return;
  const ruleIds = await ports.armedRules(input, agentId, now);
  if (ruleIds.length === 0) return;
  // Nothing written since the last check's stretch: no check to start.
  const end = await ports.transcriptEnd(input.transcriptPath);
  const read = Math.max(-1, ...own.map((check) => check.transcript?.end ?? -1));
  if (end === null || end <= read) return;
  const at = now.toISOString();
  const check: TurnLineCheck = {
    checkId: `lck_${randomUUID().replaceAll("-", "")}`,
    sessionDigest,
    agentId,
    ruleIds,
    startedAt: at,
    updatedAt: at,
    status: "running",
    turnKey: null,
    transcript: null,
    violations: [],
  };
  const started = await ports.update(
    input.evidenceRoot,
    (current) =>
      current.some((item) => item.sessionDigest === sessionDigest && item.status === "running")
        ? { checks: current, result: false }
        : { checks: [...current, check], result: true },
    { now, waitMs: LOCK_WAIT_MS },
  );
  if (!started) return;
  const launched = await ports.launch(input.executionRoot, [
    TURN_LINE_CHECK_COMMAND,
    check.checkId,
    input.provider,
    input.providerSessionId,
    input.transcriptPath,
  ]);
  if (!launched)
    await ports.update(
      input.evidenceRoot,
      (current) => ({
        checks: current.map((item) =>
          item.checkId === check.checkId
            ? { ...item, status: "unchecked" as const, reason: "launch_failed" as const }
            : item,
        ),
        result: undefined,
      }),
      { now, waitMs: LOCK_WAIT_MS },
    );
}

/**
 * The rules a line check runs for: `agentId`'s rules at step 2 or higher of the day's repeats that
 * fix the conversation language, sorted. The language rules are read only when a rule is at step
 * 2, and none is armed when they cannot be read (null).
 */
export async function armedLineCheckRules(
  repeats: readonly OwnerRuleRepeat[],
  agentId: string,
  languageRuleIds: () => Promise<readonly string[] | null>,
): Promise<string[]> {
  const stepped = repeats
    .filter((repeat) => repeat.agentId === agentId && repeat.step >= 2)
    .map((repeat) => repeat.ruleId);
  if (stepped.length === 0) return [];
  const language = new Set((await languageRuleIds()) ?? []);
  return stepped.filter((ruleId) => language.has(ruleId)).sort();
}

let repeatsSeen: { key: string; at: number; repeats: OwnerRuleRepeat[] } | null = null;

/**
 * The day's repeats, read again only when the judgment record changed or five minutes passed, so
 * a tool call does not parse the whole record; empty when it cannot be read.
 */
async function dayRepeats(evidenceRoot: string, now: Date): Promise<OwnerRuleRepeat[]> {
  const path = resolve(evidenceRoot, TURN_JUDGMENT_RECORD_PATH);
  const stats = await stat(path).catch(() => null);
  if (stats === null) return [];
  const key = `${path}\0${stats.mtimeMs}\0${stats.size}`;
  if (
    repeatsSeen !== null &&
    repeatsSeen.key === key &&
    now.getTime() - repeatsSeen.at < REPEATS_REUSED_MS
  )
    return repeatsSeen.repeats;
  const record = await readTurnJudgmentRecord(evidenceRoot, now);
  const repeats = record.status === "read" ? ownerRuleRepeats(record.entries, now) : [];
  repeatsSeen = { key, at: now.getTime(), repeats };
  return repeats;
}

export const defaultTurnLineCheckToolPorts: TurnLineCheckToolPorts = {
  agent: async (provider, providerSessionId) => {
    const found = await lookUpSessionAgent(provider, providerSessionId).catch(() => null);
    return found?.status === "agent" ? found.agent.agentId : null;
  },
  armedRules: async (input, agentId, now) =>
    armedLineCheckRules(await dayRepeats(input.evidenceRoot, now), agentId, () =>
      countedOnlyRuleIds({ ...input, now }),
    ),
  read: readTurnLineChecks,
  update: updateTurnLineChecks,
  transcriptEnd: async (path) => {
    const stats = await lstat(path).catch(() => null);
    return stats?.isFile() ? stats.size : null;
  },
  launch: async (root, args) => {
    const entry = process.env.LERVO_TERMINAL_HOOK_RUNTIME;
    return entry === undefined
      ? false
      : launchDetachedKnowledgeWorker({ root, entry, args }).catch(() => false);
  },
  now: () => new Date(),
};
