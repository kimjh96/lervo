// ADR-0738, "The turn end judges the turn": at a turn's first `Stop`, Lervo judges what the turn
// said and did against the owner rules it selected, beside the other turn-end checks. The entry is
// written `pending` before the first call; the calls take the time the handler has left; a
// confirmed violation keeps the turn open once. The session's unchecked turns are judged again
// with it, oldest first. The second `Stop` judges what the turn wrote after its first, and records
// it without holding the turn again. Lervo's own failure never holds a turn.
import { SQLITE_FILE_LOCK_WAIT_MS } from "@lervo/sqlite-connection";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  judgedTurnEntry,
  turnJudgmentTriggers,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

import { TERMINAL_STOP_RUN_LIMIT_MS } from "./terminal-hook-budget.js";
import {
  languageRules,
  recordAndHold,
  unheldCandidates,
  unheldTurns,
} from "./turn-judgment-hold.js";
import { openTurnJudgmentOffset } from "./terminal-open-turns.js";
import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { addPromiseRequirement, promiseJudged, turnPromiseWork } from "./turn-judgment-promise.js";
import { judgeTurnRange, type TurnJudgmentJob } from "./turn-judgment-run.js";

/** Claude Code ends a `Stop` handler at 30 seconds (ADR-0738, "Budget from the time left"). */
const PROVIDER_STOP_LIMIT_MS = 30_000;
/**
 * When the handler is ended: the provider's limit, or sooner for a served `Stop`, whose context
 * server ends its process once the `Stop` runs past its run limit (ADR-0784).
 */
export const TURN_JUDGMENT_HANDLER_LIMIT_MS = Math.min(
  PROVIDER_STOP_LIMIT_MS,
  TERMINAL_STOP_RUN_LIMIT_MS,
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

export interface TurnIdentity {
  /**
   * What names the turn: its open-turn marker, the prompt the transcript shows started it when no
   * marker is open, or the `Stop`'s own time when neither does.
   */
  namedBy: "marker" | "prompt" | "stop";
  turnKey: string;
  turnDigest: string;
  sessionDigest: string;
  transcript: { path: string; start: number; end: number } | null;
  agent: { agentId: string; conversationId: string | null } | null;
}

export async function identify(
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
  const path = input.transcriptPath ?? marker?.transcript?.path;
  const end = path === undefined ? null : await ports.transcriptEnd(path).catch(() => null);
  // A prompt answered without its context recorded, from the cached base or degraded, opens no
  // marker. The transcript still shows the prompt that started the turn, so every `Stop` of the
  // turn names it alike and judges it from there.
  const reading = marker === null ? ports.reading(input.provider) : null;
  const turnPrompt = reading?.turnPrompt;
  const prompt =
    path === undefined || end === null || turnPrompt === undefined
      ? null
      : await ports
          .turnPrompt(path, end, (line) => turnPrompt.call(reading, line))
          .catch(() => null);
  const namedBy = marker !== null ? "marker" : prompt !== null ? "prompt" : "stop";
  const opened =
    marker?.contextEventId ??
    (prompt === null ? `unmarked:${now.toISOString()}` : `prompt:${prompt.id}`);
  // From the turn's start: a replaced marker's, or a first prompt's absent transcript's offset 0.
  const start = prompt?.offset ?? openTurnJudgmentOffset(marker, path);
  return {
    namedBy,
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

/**
 * Writes entries within what the hook has left: the turn keys written, or null when the record
 * could not be written. `only`, `readAs`, and `shape` are `writeTurnJudgments`'s.
 */
export async function record(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  entries: readonly TurnJudgmentEntry[],
  options: {
    waitMs?: number;
    only?: "afterHold";
    readAs?: readonly TurnJudgmentEntry[];
    shape?: (taken: readonly TurnJudgmentEntry[]) => readonly TurnJudgmentEntry[];
  } = {},
): Promise<readonly string[] | null> {
  const { waitMs, ...guard } = options;
  const left = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - 1_000 - ports.clock();
  try {
    return await ports.writeRecord(input.evidenceRoot, entries, {
      now: ports.now(),
      waitMs: Math.max(0, Math.min(waitMs ?? SQLITE_FILE_LOCK_WAIT_MS, left)),
      ...guard,
    });
  } catch {
    return null;
  }
}

/** A turn the record could not hold: noted where the attention report reads it (rule_71ba2fb3). */
export async function noteUnrecorded(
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

/**
 * The earlier turns' stretches, read once, and for each that never recorded its rules, such as one
 * left `pending`, the rules its own actions and writes select; null where they cannot be read.
 */
async function earlierTurnRules(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  earlier: readonly TurnJudgmentEntry[],
  selection: Omit<Parameters<TurnJudgmentStopPorts["rules"]>[0], "triggers" | "include">,
) {
  const reading = ports.reading(input.provider);
  const earlierReads = await Promise.all(
    earlier.map((item) =>
      reading?.turnMessages === undefined
        ? null
        : ports.transcript(item.transcript!.path, item.transcript!.start, item.transcript!.end),
    ),
  );
  const earlierRules = await Promise.all(
    earlier.map((item, at) =>
      item.rules.length > 0
        ? null
        : ports.rules({
            ...selection,
            earlierTurn: true,
            triggers: turnJudgmentTriggers({
              reading,
              transcript: earlierReads[at] ?? null,
              executionRoot: input.executionRoot,
            }),
          }),
    ),
  );
  return { earlierReads, earlierRules };
}

/** `hold`: the reason is returned and the held entries are marked; otherwise both are not. */
export async function judgeWholeTurn(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  hold: boolean,
): Promise<string | null> {
  const deadline = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;
  const now = ports.now();
  const turn = await identify(input, ports, now);
  // No first `Stop` closes a prompt as it closes a marker, so another `Stop` of the same prompt
  // that is no second `Stop` finds the turn recorded: it was judged, and is never judged twice. A
  // record that cannot be read names no turn; the `pending` write below refuses it (ADR-0757).
  if (turn.namedBy === "prompt") {
    const judged = await ports.readRecord(input.evidenceRoot, now).catch(() => null);
    if (judged?.status === "read" && judged.entries.some((item) => item.turnKey === turn.turnKey))
      return null;
  }
  const entry = pendingEntry(input, turn, now);
  const left = deadline - ports.clock();
  if (left < TURN_JUDGMENT_MINIMUM_MS) {
    if (!(await record(input, ports, [uncheckedEntry(entry, "budget", now)])))
      await noteUnrecorded(input, ports, turn, now);
    return null;
  }
  // Written before any call. Its lock wait comes out of the time left and never leaves less than
  // the minimum; a turn the record cannot hold gets no call.
  if (!(await record(input, ports, [entry], { waitMs: left - TURN_JUDGMENT_MINIMUM_MS }))) {
    await noteUnrecorded(input, ports, turn, now);
    return null;
  }
  const held = await ports.readRecord(input.evidenceRoot, now);
  // Unreadable since the write: no judgment of it could be recorded, so no call is made (ADR-0757).
  if (held.status === "unreadable") {
    await noteUnrecorded(input, ports, turn, now);
    return null;
  }
  const recorded = held.entries;
  const earlier = recorded
    .filter(
      (item) =>
        item.sessionDigest === turn.sessionDigest &&
        item.turnKey !== turn.turnKey &&
        item.status === "unchecked" &&
        item.transcript !== null,
    )
    .slice(0, EARLIER_TURNS);
  // What no hold reached is held now, with the turn's own and earlier violations (ADR-0753); a
  // second `Stop` that judges its turn again holds nothing, so it takes none. Which candidates a
  // hold may name is known once their rules are read (ADR-0770).
  const candidates = hold ? unheldCandidates(recorded, turn, earlier, now) : [];
  // Read once: its actions and writes select narrower rules, and the judgment reads its words.
  const reading = ports.reading(input.provider);
  const read =
    turn.transcript === null || reading?.turnMessages === undefined
      ? null
      : await ports.transcript(turn.transcript.path, turn.transcript.start, turn.transcript.end);
  const selection = {
    evidenceRoot: input.evidenceRoot,
    executionRoot: input.executionRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now,
  };
  const { earlierReads, earlierRules } = await earlierTurnRules(input, ports, earlier, selection);
  const [rules, work] = await Promise.all([
    ports.rules({
      ...selection,
      triggers: turnJudgmentTriggers({
        reading,
        transcript: read,
        executionRoot: input.executionRoot,
      }),
      include: [
        ...earlier.flatMap((item) => item.rules.map((rule) => rule.ruleId)),
        ...candidates.flatMap((item) => [
          ...item.violations.map((violation) => violation.ruleId),
          ...(item.afterHold?.violations ?? []).map((violation) => violation.ruleId),
        ]),
      ],
    }),
    // Earlier turns are judged against the records open when each ended, so a record closed
    // since then is read too.
    turnPromiseWork(
      ports,
      input.evidenceRoot,
      turn.agent,
      earlier.reduce<string | null>(
        (since, item) =>
          since === null || Date.parse(item.at) < Date.parse(since) ? item.at : since,
        null,
      ),
    ),
  ]);
  if (rules === null) {
    await record(input, ports, [uncheckedEntry(entry, "rules_unreadable", ports.now())]);
    return null;
  }
  for (const chosen of earlierRules)
    for (const [ruleId, rule] of chosen?.byId ?? [])
      if (!rules.byId.has(ruleId)) rules.byId.set(ruleId, rule);
  addPromiseRequirement(rules.byId, work);
  const countedOnly = languageRules(rules.byId);
  const unheld = unheldTurns(candidates, countedOnly);
  const jobs: TurnJudgmentJob[] = [
    // An earlier turn whose rules cannot be read now stays unchecked for a later judgment.
    ...earlier.flatMap((item, at): TurnJudgmentJob[] => {
      const own = earlierRules[at];
      if (item.rules.length === 0 && own === null) return [];
      return [
        {
          entry: item,
          range: item.transcript,
          lastMessage: null,
          ...promiseJudged(
            item.rules.length === 0
              ? own!.selected
              : item.rules.flatMap(({ ruleId }) => rules.byId.get(ruleId) ?? []),
            work,
            item.rules.length === 0,
            item.at,
          ),
          read: earlierReads[at] ?? null,
        },
      ];
    }),
    {
      entry,
      range: turn.transcript,
      lastMessage: input.lastAssistantMessage,
      ...promiseJudged(rules.selected, work, true),
      read,
    },
  ];
  const bound = await ports.openAsk(input.provider, deadline);
  const results = await Promise.all(
    jobs.map((job) => judgeTurnRange(job, input.provider, input.executionRoot, ports, bound.ask)),
  );
  const finished = ports.now();
  return recordAndHold((entries, guard) => record(input, ports, entries, guard), {
    jobs,
    entries: jobs.map((job, at) =>
      judgedTurnEntry(job.entry, job.rules, results[at]!, bound.judge, finished),
    ),
    earlier,
    unheld,
    ruleText: rules.byId,
    countedOnly,
    hold,
  });
}
