// ADR-0738, "The turn end judges the turn": at a turn's first `Stop`, Lervo judges what the turn
// said and did against the owner rules it selected, beside the other turn-end checks. The entry is
// written `pending` before the first call; the calls take the time the handler has left; a
// confirmed violation keeps the turn open once. The session's unchecked turns are judged again
// with it, oldest first. The second `Stop` judges what the turn wrote after its first, and records
// it without holding the turn again. Lervo's own failure never holds a turn.
import { SQLITE_FILE_LOCK_WAIT_MS } from "@lervo/sqlite-connection";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  turnJudgmentTriggers,
  type TurnJudgmentAfterHold,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

import { TERMINAL_CONTEXT_RUN_LIMIT_MS } from "./terminal-hook-budget.js";
import { turnJudgmentHoldText } from "./turn-judgment-hold-text.js";
import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { judgeTurnRange, judgedEntry, type TurnJudgmentJob } from "./turn-judgment-run.js";

/** Claude Code ends a `Stop` handler at 30 seconds (ADR-0738, "Budget from the time left"). */
const PROVIDER_STOP_LIMIT_MS = 30_000;
/**
 * When the handler is ended: the provider's limit, or sooner for a served hook, whose context
 * server ends its process once a hook runs past its run limit.
 */
export const TURN_JUDGMENT_HANDLER_LIMIT_MS = Math.min(
  PROVIDER_STOP_LIMIT_MS,
  TERMINAL_CONTEXT_RUN_LIMIT_MS,
);
/** What the hook keeps for its answer after the calls. */
export const TURN_JUDGMENT_MARGIN_MS = 3_000;
/** Below this much time left, no call is made and the turn is `unchecked` (`budget`). */
export const TURN_JUDGMENT_MINIMUM_MS = 8_000;
/** Earlier unchecked turns of the session judged again with this one, oldest first. */
const EARLIER_TURNS = 2;

export interface TurnJudgmentStopInput {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  lastAssistantMessage: string | null;
  transcriptPath?: string;
  /** When the hook started, on the `performance.now()` clock. */
  startedAt: number;
}

interface TurnIdentity {
  turnKey: string;
  turnDigest: string;
  sessionDigest: string;
  transcript: { path: string; start: number; end: number } | null;
  agent: { agentId: string; conversationId: string | null } | null;
}

async function identify(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  now: Date,
): Promise<TurnIdentity> {
  const [marker, agent] = await Promise.all([
    ports
      .marker(input.evidenceRoot, sha256(`${input.provider}\0${input.providerSessionId}`), now)
      .catch(() => null),
    ports.agent(input.provider, input.providerSessionId).catch(() => null),
  ]);
  const opened = marker?.contextEventId ?? `unmarked:${now.toISOString()}`;
  const path = input.transcriptPath ?? marker?.transcript?.path;
  const start = marker?.transcript?.offset;
  const end =
    path === undefined || start === undefined
      ? null
      : await ports.transcriptEnd(path).catch(() => null);
  return {
    turnKey: sha256(`${input.provider}\0${input.providerSessionId}\0${opened}`),
    turnDigest: marker?.providerTurnDigest ?? sha256(opened),
    // The digest the turn's rule checks name the session by (terminal-turn-rules.ts).
    sessionDigest: sha256(input.providerSessionId),
    transcript:
      path === undefined || start === undefined || end === null || end < start
        ? null
        : { path, start, end },
    agent,
  };
}

function pendingEntry(
  input: TurnJudgmentStopInput,
  turn: TurnIdentity,
  now: Date,
): TurnJudgmentEntry {
  return {
    turnKey: turn.turnKey,
    at: now.toISOString(),
    updatedAt: now.toISOString(),
    agentId: turn.agent?.agentId ?? null,
    sessionDigest: turn.sessionDigest,
    turnDigest: turn.turnDigest,
    provider: input.provider,
    judge: null,
    status: "pending",
    rules: [],
    violations: [],
    transcript: turn.transcript,
  };
}

const uncheckedEntry = (
  entry: TurnJudgmentEntry,
  reason: NonNullable<TurnJudgmentEntry["reason"]>,
  now: Date,
): TurnJudgmentEntry => ({ ...entry, status: "unchecked", reason, updatedAt: now.toISOString() });

/** Writes entries within what the hook has left; false when the record could not be written. */
async function record(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  entries: readonly TurnJudgmentEntry[],
  waitMs?: number,
): Promise<boolean> {
  const left = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - 1_000 - ports.clock();
  try {
    await ports.writeRecord(input.evidenceRoot, entries, {
      now: ports.now(),
      waitMs: Math.max(0, Math.min(waitMs ?? SQLITE_FILE_LOCK_WAIT_MS, left)),
    });
    return true;
  } catch {
    return false;
  }
}

/** A turn the record could not hold: noted where the attention report reads it (rule_71ba2fb3). */
async function noteUnrecorded(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  turn: TurnIdentity,
  now: Date,
): Promise<void> {
  await ports
    .noteUnrecorded(input.evidenceRoot, {
      at: now.toISOString(),
      sessionDigest: turn.sessionDigest,
      agentId: turn.agent?.agentId ?? null,
    })
    .catch(() => undefined);
}

/**
 * Judges the turn its first `Stop` ends, and the session's earlier unchecked turns with it: the
 * reason that keeps the turn open once, or null. It never throws, and a judgment that could not
 * finish lets the turn end and stays `unchecked`.
 */
export async function turnJudgmentAtStop(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<string | null> {
  try {
    return await judgeWholeTurn(input, ports, true);
  } catch {
    return null;
  }
}

/** `hold`: the reason is returned and the held entries are marked; otherwise both are not. */
async function judgeWholeTurn(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  hold: boolean,
): Promise<string | null> {
  const deadline = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;
  const now = ports.now();
  const turn = await identify(input, ports, now);
  const entry = pendingEntry(input, turn, now);
  const left = deadline - ports.clock();
  if (left < TURN_JUDGMENT_MINIMUM_MS) {
    if (!(await record(input, ports, [uncheckedEntry(entry, "budget", now)])))
      await noteUnrecorded(input, ports, turn, now);
    return null;
  }
  // Written before any call. Its lock wait comes out of the time left and never leaves less than
  // the minimum; a turn the record cannot hold gets no call.
  if (!(await record(input, ports, [entry], left - TURN_JUDGMENT_MINIMUM_MS))) {
    await noteUnrecorded(input, ports, turn, now);
    return null;
  }
  const earlier = (await ports.readRecord(input.evidenceRoot, now).catch(() => []))
    .filter(
      (item) =>
        item.sessionDigest === turn.sessionDigest &&
        item.turnKey !== turn.turnKey &&
        item.status === "unchecked" &&
        item.transcript !== null,
    )
    .slice(0, EARLIER_TURNS);
  // Read once: its actions and writes select narrower rules, and the judgment reads its words.
  const reading = ports.reading(input.provider);
  const read =
    turn.transcript === null || reading?.turnMessages === undefined
      ? null
      : await ports.transcript(turn.transcript.path, turn.transcript.start, turn.transcript.end);
  const [rules, openWork] = await Promise.all([
    ports.rules({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      now,
      triggers: turnJudgmentTriggers({
        reading,
        transcript: read,
        executionRoot: input.executionRoot,
      }),
      include: earlier.flatMap((item) => item.rules.map((rule) => rule.ruleId)),
    }),
    turn.agent?.conversationId
      ? ports
          .openWork(input.evidenceRoot, {
            agentId: turn.agent.agentId,
            conversationId: turn.agent.conversationId,
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  if (rules === null) {
    await record(input, ports, [uncheckedEntry(entry, "rules_unreadable", ports.now())]);
    return null;
  }
  const jobs: TurnJudgmentJob[] = [
    ...earlier.map((item) => ({
      entry: item,
      range: item.transcript,
      lastMessage: null,
      openWork: [],
      // Rules a turn was never told it selected, as with a turn left pending, are the current set.
      rules:
        item.rules.length === 0
          ? rules.selected
          : item.rules.flatMap(({ ruleId }) => rules.byId.get(ruleId) ?? []),
    })),
    {
      entry,
      range: turn.transcript,
      lastMessage: input.lastAssistantMessage,
      openWork,
      rules: rules.selected,
      read,
    },
  ];
  const bound = await ports.openAsk(input.provider, deadline);
  const results = await Promise.all(
    jobs.map((job) => judgeTurnRange(job, input.provider, input.executionRoot, ports, bound.ask)),
  );
  const finished = ports.now();
  const entries = jobs.map((job, at) =>
    judgedEntry(job.entry, job.rules, results[at]!, bound.judge, finished),
  );
  const reason = hold
    ? turnJudgmentHoldText(
        entries.map((item) => ({
          earlierTurnEndedAt: item.turnKey === entry.turnKey ? null : item.at,
          violations: item.violations,
          ruleText: rules.byId,
        })),
      )
    : null;
  await record(
    input,
    ports,
    entries.map((item) =>
      reason !== null && item.violations.length > 0 ? { ...item, held: true as const } : item,
    ),
  );
  return reason;
}

/**
 * The second `Stop` of a turn its first held: it judges what the turn wrote after the first, when
 * the first judged the turn, and the whole turn otherwise. It records what it finds and never
 * holds the turn again. It never throws.
 */
export async function turnJudgmentAtReenteredStop(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<void> {
  try {
    await judgeAfterHold(input, ports);
  } catch {
    // The turn ends; an entry left pending reads as unchecked.
  }
}

async function judgeAfterHold(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<void> {
  const now = ports.now();
  const turn = await identify(input, ports, now);
  const first = (await ports.readRecord(input.evidenceRoot, now).catch(() => [])).find(
    (item) => item.turnKey === turn.turnKey,
  );
  if (first?.status !== "judged" || first.transcript === null || turn.transcript === null) {
    await judgeWholeTurn(input, ports, false);
    return;
  }
  const deadline = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;
  const after = (afterHold: TurnJudgmentAfterHold) =>
    record(input, ports, [{ ...first, updatedAt: ports.now().toISOString(), afterHold }]);
  if (deadline - ports.clock() < TURN_JUDGMENT_MINIMUM_MS) {
    await after({ status: "unchecked", reason: "budget", violations: [] });
    return;
  }
  const rules = await ports.rules({
    evidenceRoot: input.evidenceRoot,
    executionRoot: input.executionRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now,
    include: first.rules.map((rule) => rule.ruleId),
  });
  if (rules === null) {
    await after({ status: "unchecked", reason: "rules_unreadable", violations: [] });
    return;
  }
  const bound = await ports.openAsk(input.provider, deadline);
  const result = await judgeTurnRange(
    {
      entry: first,
      range: { path: first.transcript.path, start: first.transcript.end, end: turn.transcript.end },
      lastMessage: input.lastAssistantMessage,
      openWork: [],
      rules: first.rules.flatMap(({ ruleId }) => rules.byId.get(ruleId) ?? []),
    },
    input.provider,
    input.executionRoot,
    ports,
    bound.ask,
  );
  await after(
    result.judgment.status === "judged"
      ? { status: "judged", violations: result.judgment.violations }
      : { status: "unchecked", reason: result.judgment.reason, violations: [] },
  );
}
