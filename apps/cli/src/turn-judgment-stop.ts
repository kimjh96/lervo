// ADR-0738, "The turn end judges the turn": at a turn's first `Stop`, Lervo judges what the turn
// said and did against the owner rules it selected, beside the other turn-end checks. The entry is
// written `pending` before the first call; the calls take the time the handler has left; a
// confirmed violation keeps the turn open once. A `Stop` judges only its own turn: the session's
// earlier unchecked turns are the resident's (ADR-0796), and what it confirms there the next `Stop`
// holds (ADR-0753) unless the session's next tool call already sent it back (ADR-0854). The second
// `Stop` judges what the turn wrote after its first, and records it without holding the turn again.
// Every confirmed violation no hold names goes to the session's send-back record, whatever its
// rule. Lervo's own failure never holds a turn.
import { SQLITE_FILE_LOCK_WAIT_MS } from "@lervo/sqlite-connection";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  judgedTurnEntry,
  recordedJudgmentAsk,
  turnJudgmentScope,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

import { TERMINAL_STOP_RUN_LIMIT_MS } from "./terminal-hook-budget.js";
import {
  languageRules,
  recordAndHold,
  unheldCandidates,
  unheldTurns,
  violationPlace,
} from "./turn-judgment-hold.js";
import { stopAssignmentScopes } from "./assignment-scope-check.js";
import { openTurnJudgmentOffset } from "./terminal-open-turns.js";
import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { addPromiseRequirement, promiseJudged, turnPromiseWork } from "./turn-judgment-promise.js";
import { judgeTurnRange } from "./turn-judgment-run.js";
import {
  heldUnlessSentBack,
  sendBackRecorded,
  sessionSendBacks,
} from "./turn-judgment-send-back.js";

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
    session: { id: input.providerSessionId, conversationId: turn.agent?.conversationId ?? null },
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
 * Judges the turn its first `Stop` ends: the reason that keeps the turn open once, or null. It
 * never throws, and a judgment that could not finish lets the turn end and stays `unchecked`.
 */
export async function turnJudgmentAtStop(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  holdsNothing?: () => void,
): Promise<string | null> {
  try {
    return await judgeWholeTurn(input, ports, true, holdsNothing);
  } catch {
    return null;
  }
}

/**
 * `hold`: the reason is returned and the held entries are marked; otherwise both are not.
 * `holdsNothing`, given by a `Stop` whose answer is served: called as soon as no earlier turn's
 * violation is left to hold, so the answer goes out then; the turn's own judgment goes on without
 * a hold, and what it finds goes back at the session's next tool call (ADR-0845, ADR-0854). The
 * session's next `Stop` holds it only when that send-back could not be written (ADR-0753).
 */
export async function judgeWholeTurn(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  hold: boolean,
  holdsNothing?: () => void,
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
  // What no hold reached is held now, with the turn's own violations (ADR-0753): an earlier turn
  // the resident judged is held here (ADR-0796). A second `Stop` that judges its turn again holds
  // nothing, so it takes none. Which candidates a hold may name is known once their rules are read
  // (ADR-0770).
  const candidates = hold ? unheldCandidates(held.entries, turn, now) : [];
  let holds = hold;
  // Whether an earlier turn is left to hold is known before the rules are read when no candidate
  // exists, and once they are read otherwise (ADR-0845).
  const answerWhenNothingHeld = (earlierToHold: number) => {
    if (!holds || earlierToHold > 0 || holdsNothing === undefined) return;
    holds = false;
    holdsNothing();
  };
  answerWhenNothingHeld(candidates.length);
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
  const [rules, work, sentBack] = await Promise.all([
    ports.rules({
      ...selection,
      ...turnJudgmentScope({ reading, transcript: read, executionRoot: input.executionRoot }),
      include: candidates.flatMap((item) => [
        ...item.violations.map((violation) => violation.ruleId),
        ...(item.afterHold?.violations ?? []).map((violation) => violation.ruleId),
      ]),
    }),
    turnPromiseWork(ports, input.evidenceRoot, turn.agent),
    sessionSendBacks(input, ports),
  ]);
  if (rules === null) {
    await record(input, ports, [uncheckedEntry(entry, "rules_unreadable", ports.now())]);
    return null;
  }
  addPromiseRequirement(rules.byId, work);
  const countedOnly = heldUnlessSentBack(sentBack, languageRules(rules.byId));
  const unheld = unheldTurns(candidates, countedOnly);
  answerWhenNothingHeld(unheld.length);
  const job = {
    entry,
    range: turn.transcript,
    lastMessage: input.lastAssistantMessage,
    ...promiseJudged(rules.selected, work, true),
    read,
  };
  const bound = await ports.openAsk(input.provider, deadline);
  const ask = recordedJudgmentAsk({
    root: input.evidenceRoot,
    ask: bound.ask,
    call: {
      source: "turn_end",
      ...bound.judge,
      sessionDigest: entry.sessionDigest,
      turnKey: entry.turnKey,
      wordsEnd: null,
    },
    now: ports.now,
  });
  const scopes = stopAssignmentScopes(input, turn.agent, ports, deadline);
  const result = await judgeTurnRange(
    { ...job, scopes },
    input.provider,
    input.executionRoot,
    ports,
    ask,
  );
  const own = judgedTurnEntry(entry, job.rules, result, bound.judge, ports.now());
  let written = false;
  const reason = await recordAndHold(
    async (entries, guard) => {
      const keys = await record(input, ports, entries, guard);
      written = keys?.includes(own.turnKey) === true;
      return keys;
    },
    { own, unheld, ruleText: rules.byId, countedOnly, hold: holds },
  );
  // ADR-0854: what the hold did not name goes back at the session's next tool call; a turn the
  // record could not hold sends nothing, as nothing of its judgment is recorded.
  if (written) {
    const place = violationPlace(own, "turn");
    await sendBackRecorded(input, ports, {
      entry: own,
      part: "turn",
      stretch: own.transcript,
      rules: job.rules,
      judgment: result.judgment,
      send:
        reason === null
          ? own.violations
          : own.violations.filter((violation) => countedOnly(violation, place)),
    });
  }
  return reason;
}
