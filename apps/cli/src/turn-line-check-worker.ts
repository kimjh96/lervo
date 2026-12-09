// ADR-0744, "A line check at the next tool call": the detached worker a tool hook starts. It names
// the turn the session is in the way `Stop` names it, reads the words written since the last check
// of that turn, judges them against the rules the check was started for with the same two calls a
// turn judgment makes, and records what it found for the next tool hook. It never holds or ends a
// turn; `Stop` still judges the whole turn and counts each break once.
import {
  readTurnLineChecks,
  updateTurnLineChecks,
  type TurnLineCheck,
  type TurnLineCheckUncheckedReason,
} from "@lervo/repository-knowledge-runtime";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { resolveTerminalRoots } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { defaultTurnJudgmentStopPorts, type TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import {
  defaultTurnJudgmentRulePorts,
  type TurnJudgmentRule,
  type TurnJudgmentRulePorts,
} from "./turn-judgment-rules.js";
import { judgeTurnRange } from "./turn-judgment-run.js";
import { identify } from "./turn-judgment-stop.js";

/** How long the calls may take; a check left `running` past its 90 seconds reads as ended. */
export const TURN_LINE_CHECK_CALL_LIMIT_MS = 60_000;
/** How long the worker waits for the record's lock. */
const LOCK_WAIT_MS = 5_000;

export interface TurnLineCheckWorkerInput {
  evidenceRoot: string;
  executionRoot: string;
  checkId: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptPath: string;
}

export type TurnLineCheckWorkerPorts = Omit<TurnJudgmentStopPorts, "openAsk"> & {
  openAsk: OpenTurnJudgmentAsk;
  repositoryWide: TurnJudgmentRulePorts["repositoryWide"];
  readChecks: typeof readTurnLineChecks;
  updateChecks: typeof updateTurnLineChecks;
};

type Finding = Pick<TurnLineCheck, "status" | "turnKey" | "transcript" | "violations"> & {
  reason?: TurnLineCheckUncheckedReason;
};

const unchecked = (
  reason: TurnLineCheckUncheckedReason,
  turnKey: string | null = null,
  transcript: TurnLineCheck["transcript"] = null,
): Finding => ({ status: "unchecked", reason, turnKey, transcript, violations: [] });

/**
 * Runs the check `checkId` names and records what it found; false when no running check has the
 * ID, which a check the hook gave up on or another worker finished does not.
 */
export async function runTurnLineCheck(
  input: TurnLineCheckWorkerInput,
  ports: TurnLineCheckWorkerPorts,
): Promise<boolean> {
  const record = await ports.readChecks(input.evidenceRoot, ports.now());
  if (record.status === "unreadable") return false;
  const check = record.checks.find((item) => item.checkId === input.checkId);
  if (check?.status !== "running") return false;
  const finding = await judgeLines(input, ports, check, record.checks).catch((): Finding =>
    unchecked("call_failed"),
  );
  const at = ports.now();
  return ports.updateChecks(
    input.evidenceRoot,
    (checks) => {
      // A check that read as ended meanwhile keeps that reading: the hook already treated it so.
      const own = checks.find((item) => item.checkId === input.checkId);
      if (own?.status !== "running") return { checks, result: false };
      const done: TurnLineCheck = {
        ...own,
        ...finding,
        updatedAt: at.toISOString(),
      };
      if (finding.reason === undefined) delete done.reason;
      return {
        checks: checks.map((item) => (item.checkId === input.checkId ? done : item)),
        result: true,
      };
    },
    { now: at, waitMs: LOCK_WAIT_MS },
  );
}

async function judgeLines(
  input: TurnLineCheckWorkerInput,
  ports: TurnLineCheckWorkerPorts,
  check: TurnLineCheck,
  checks: readonly TurnLineCheck[],
): Promise<Finding> {
  const now = ports.now();
  const turn = await identify(
    { ...input, lastAssistantMessage: null, startedAt: ports.clock() },
    ports,
    now,
  );
  // Words no open turn or prompt names have no start, so `identify` gives them no transcript
  // range; they are left to `Stop`, which names them by its own time.
  if (turn.transcript === null) return unchecked("turn_unnamed");
  const start = Math.max(
    turn.transcript.start,
    ...checks
      .filter(
        (item) =>
          item.sessionDigest === check.sessionDigest &&
          item.turnKey === turn.turnKey &&
          item.transcript !== null,
      )
      .map((item) => item.transcript!.end),
  );
  const range = { path: turn.transcript.path, start, end: turn.transcript.end };
  const nothing: Finding = {
    status: "judged",
    turnKey: turn.turnKey,
    transcript: { start, end: Math.max(start, range.end) },
    violations: [],
  };
  if (range.end <= start) return nothing;
  const wide = await ports.repositoryWide({ ...input, now }).catch(() => null);
  if (wide === null) return unchecked("rules_unreadable", turn.turnKey);
  const rules: TurnJudgmentRule[] = wide.filter(
    (rule) => rule.fixedLanguage !== undefined && check.ruleIds.includes(rule.ruleId),
  );
  if (rules.length === 0) return nothing;
  const bound = await ports.openAsk(input.provider, ports.clock() + TURN_LINE_CHECK_CALL_LIMIT_MS);
  const result = await judgeTurnRange(
    { range, lastMessage: null, openWork: [], rules },
    input.provider,
    input.executionRoot,
    ports,
    bound.ask,
  );
  if (result.judgment.status === "unchecked")
    return unchecked(result.judgment.reason, turn.turnKey);
  return {
    ...nothing,
    transcript: { start, end: result.end ?? range.end },
    violations: result.judgment.violations.map(({ ruleId, kind, index, quote }) => ({
      ruleId,
      kind,
      index,
      quote,
    })),
  };
}

/** The hook runtime's `line-check` command: `<checkId> <provider> <sessionId> <transcriptPath>`. */
export async function runTurnLineCheckCommand(
  cwd: string,
  args: readonly string[],
  openAsk: OpenTurnJudgmentAsk,
): Promise<void> {
  const [checkId, provider, providerSessionId, transcriptPath] = args;
  if (
    checkId === undefined ||
    (provider !== "claude" && provider !== "codex") ||
    providerSessionId === undefined ||
    transcriptPath === undefined
  )
    return;
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(cwd);
  await runTurnLineCheck(
    { evidenceRoot, executionRoot, checkId, provider, providerSessionId, transcriptPath },
    {
      ...defaultTurnJudgmentStopPorts,
      openAsk,
      repositoryWide: defaultTurnJudgmentRulePorts.repositoryWide,
      readChecks: readTurnLineChecks,
      updateChecks: updateTurnLineChecks,
    },
  );
}
