// ADR-0816: what held each of the context server's slots when it declined a hook as `busy`. The
// server takes its own slot's state at once, and asks each busy lane for its own over IPC, so the
// stats name the work behind every busy decline (resident-context-socket.md). Code names only:
// a kind, a phase, and work names, never a path, session, or prompt.
import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import type { TerminalContextKind } from "./terminal-context-request.js";

/**
 * Where an accepted request is: passed to a lane that does not hold its connection yet
 * (`handoff`), answered `A` and waiting for the client's commit (`commit_wait`), running before
 * it answered (`hook`), draining its records after its answer (`records`), or running the work
 * after its drain, such as a prompt's cached base (`after_drain`).
 */
export type TerminalContextPhase = "handoff" | "commit_wait" | "hook" | "records" | "after_drain";

const PHASES: ReadonlySet<string> = new Set<TerminalContextPhase>([
  "handoff",
  "commit_wait",
  "hook",
  "records",
  "after_drain",
]);

/**
 * What a process that holds a request says about it: its phase and the work still running, `null`
 * when the request left work running that has no name, as work after the drain that did not end.
 */
export interface TerminalContextPhaseReport {
  phase: TerminalContextPhase;
  work: readonly TerminalWorkName[] | null;
}

/**
 * A slot that held a request at the decline: the request's kind, how long the slot had held it,
 * and its phase and work, each `null` when the lane did not answer in time: unknown, never none.
 */
export interface TerminalContextHolding {
  kind: TerminalContextKind;
  heldMilliseconds: number;
  phase: TerminalContextPhase | null;
  work: readonly TerminalWorkName[] | null;
}

/**
 * One lane at a busy decline. Without a request it is `stopped`, waiting out a failure
 * (`failure_wait`), still `loading`, told to finish (`finishing`), `free` but unreachable over
 * its channel, or `free`.
 */
export type TerminalContextLaneSlot =
  | { lane: number; state: "holding"; holding: TerminalContextHolding }
  | {
      lane: number;
      state: "stopped" | "failure_wait" | "loading" | "finishing" | "unreachable" | "free";
    };

/** A work name as code writes it; anything else from a lane is no report. */
const WORK_NAME = /^[a-z][a-z0-9_]{0,63}$/u;

/** Reads a lane's report of the request it holds; `null` when it is malformed. */
export function terminalContextPhaseReport(value: unknown): TerminalContextPhaseReport | null {
  if (typeof value !== "object" || value === null) return null;
  const report = value as Record<string, unknown>;
  if (typeof report.phase !== "string" || !PHASES.has(report.phase)) return null;
  const phase = report.phase as TerminalContextPhase;
  if (report.work === null) return { phase, work: null };
  if (!Array.isArray(report.work)) return null;
  if (!report.work.every((name) => typeof name === "string" && WORK_NAME.test(name))) return null;
  return { phase, work: report.work as TerminalWorkName[] };
}

/** What a lane holds while busy: its request's kind and when it was handed over. */
export interface TerminalContextLaneHeld {
  kind: TerminalContextKind;
  at: number;
}

/** What the server knows of one lane, the facts its slot at a busy decline is judged from. */
export interface TerminalContextLaneFacts {
  readonly number: number;
  /** The lane's process, `null` while none runs. */
  child: { readonly connected: boolean } | null;
  /** Before this time a lane that failed waits instead of starting again. */
  notBefore: number;
  busy: TerminalContextLaneHeld | null;
  /** The connection still being passed to it, which it does not hold yet. */
  passing: object | null;
  wanted: boolean;
  ready: boolean;
}

/**
 * How long a busy decline waits for a lane to say what it holds. A lane whose event loop a hook
 * holds longer answers late, and its phase and work are recorded as unknown.
 */
const HOLDING_REPLY_MILLISECONDS = 1000;

/**
 * The `holding` questions a server asks its lanes: `ask` sends one under a fresh number and
 * resolves with the lane's report, `null` when it holds nothing (its `idle` is on the way: a lane
 * about to exit still reports the request it overran on), or
 * `undefined` when it did not answer in time; `answer` resolves the question a reply names.
 */
export type TerminalContextHoldingQuestions = ReturnType<typeof terminalContextHoldingQuestions>;

export function terminalContextHoldingQuestions() {
  let asked = 0;
  const replies = new Map<number, (report: TerminalContextPhaseReport | null) => void>();
  return {
    ask(send: (query: number) => void) {
      return new Promise<TerminalContextPhaseReport | null | undefined>((resolveReport) => {
        asked += 1;
        const query = asked;
        const timer = setTimeout(() => {
          replies.delete(query);
          resolveReport(undefined);
        }, HOLDING_REPLY_MILLISECONDS);
        timer.unref();
        replies.set(query, (report) => {
          clearTimeout(timer);
          replies.delete(query);
          resolveReport(report);
        });
        send(query);
      });
    },
    answer(query: number, report: TerminalContextPhaseReport | null) {
      replies.get(query)?.(report);
    },
  };
}

/** What lane `lane` is at time `at`, the busy decline's; `ask` asks a busy lane what it holds. */
export async function terminalContextLaneSlot(
  lane: TerminalContextLaneFacts,
  at: number,
  ask: () => Promise<TerminalContextPhaseReport | null | undefined>,
): Promise<TerminalContextLaneSlot> {
  const number = lane.number;
  if (lane.child === null)
    return { lane: number, state: at < lane.notBefore ? "failure_wait" : "stopped" };
  if (lane.busy !== null) {
    const base = { kind: lane.busy.kind, heldMilliseconds: Math.max(0, at - lane.busy.at) };
    // The lane does not hold the connection yet: nothing runs for it there.
    if (lane.passing !== null)
      return { lane: number, state: "holding", holding: { ...base, phase: "handoff", work: [] } };
    const report = await ask();
    if (report === null) return { lane: number, state: "free" };
    return {
      lane: number,
      state: "holding",
      holding: { ...base, phase: report?.phase ?? null, work: report?.work ?? null },
    };
  }
  if (!lane.wanted) return { lane: number, state: "finishing" };
  if (!lane.ready) return { lane: number, state: "loading" };
  return { lane: number, state: lane.child.connected ? "free" : "unreachable" };
}

/**
 * Every lane's slot at one time `at`. A busy lane is asked through `questions` what it holds, and
 * `send` delivers that question, under its number, to the lane.
 */
export function terminalContextLaneSlots<Lane extends TerminalContextLaneFacts>(
  lanes: readonly Lane[],
  at: number,
  questions: TerminalContextHoldingQuestions,
  send: (lane: Lane, query: number) => void,
): Promise<TerminalContextLaneSlot[]> {
  return Promise.all(
    lanes.map((lane) =>
      terminalContextLaneSlot(lane, at, () => questions.ask((query) => send(lane, query))),
    ),
  );
}

/** The stats count the server itself as lane 1, as they do for the hooks it serves. */
export const TERMINAL_CONTEXT_SERVER_LANE = 1;

/**
 * Every slot at a busy decline, the server's own first: holding the request it serves, or free.
 */
export function terminalContextDeclineSlots(
  server: TerminalContextHolding | null,
  lanes: readonly TerminalContextLaneSlot[],
): TerminalContextLaneSlot[] {
  const lane = TERMINAL_CONTEXT_SERVER_LANE;
  return [
    server === null ? { lane, state: "free" } : { lane, state: "holding", holding: server },
    ...lanes,
  ];
}
