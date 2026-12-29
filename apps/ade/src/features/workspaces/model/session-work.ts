// Whether an agent's work runs in a session, as one decision (Lervo ADE agents, "The sidebar"): a
// turn, anything its provider reports still running, and a command it handed Lervo all run; a time
// or a merge it waits for does not. The agent list, a conversation's row, and the status line all
// ask here, so they never disagree, and no kind of work is an exception.
import type { SessionWait } from "@lervo/session-host-contract";

import {
  runsInBackground,
  runsTurn,
  type SessionOfAgent,
  sessionsOf,
  visibleStatus,
} from "./decisions";
import type { SessionBackground, SessionStatus, Workspace } from "./types";

/** What the session host last said of every session, by session ID. */
export interface LiveSessions {
  readonly statuses: Readonly<Record<string, SessionStatus | undefined>>;
  readonly backgrounds: Readonly<Record<string, SessionBackground | undefined>>;
}

/** What an agent does in a session: needs the owner, works, or only waits. */
export type WorkState = "needsYou" | "working" | "waiting";

/** Something that runs for an agent beside its turn. */
export type RunningTask = SessionBackground["tasks"][number];

type Waits = Pick<SessionOfAgent, "waits">;

/**
 * What runs for the agent beside its turn: every task its provider reports, whatever its kind, and
 * each command it handed Lervo, which its work record names.
 */
export function tasksOf(session: Waits, background: SessionBackground | undefined): RunningTask[] {
  const handed = (session.waits ?? []).filter((wait) => wait.on === "run");
  return [
    ...(runsInBackground(background) ? background.tasks : []),
    ...handed.map((wait) => ({
      id: wait.itemId,
      kind: "command" as const,
      description: wait.title,
      startedAtMs: Date.parse(wait.since),
    })),
  ];
}

/** What the agent waits for while nothing runs for it: a time or a merge, the earliest first. */
export const waitsOf = (session: Waits): SessionWait[] =>
  (session.waits ?? []).filter((wait) => wait.on !== "run");

/** What the agent does in the session. Needing the owner wins over work, and work over waiting. */
export function workState(session: SessionOfAgent, live: LiveSessions): WorkState | null {
  const turn = visibleStatus(live.statuses[session.sessionId]);
  if (turn !== null) return turn;
  if (tasksOf(session, live.backgrounds[session.sessionId]).length > 0) return "working";
  return waitsOf(session).length > 0 ? "waiting" : null;
}

/**
 * The sub-conversations ready to close (ADR-0700): all their work has ended, no agent works or waits
 * on the person in them, and the person is not reading them. A close stops their sessions, so one
 * where anything still runs stays, a command left after the last turn too.
 */
export function finishedSubConversations(
  workspaces: readonly Workspace[],
  live: LiveSessions,
  selected: string | null,
): Workspace[] {
  const active = (session: SessionOfAgent) => {
    const state = workState(session, live);
    return state === "working" || state === "needsYou";
  };
  return workspaces.filter(
    (workspace) =>
      workspace.parentWorkspaceId !== undefined &&
      workspace.doneAt !== undefined &&
      workspace.workspaceId !== selected &&
      !sessionsOf(workspace).some(active),
  );
}

/**
 * How many agents have work in the listed conversations that ends with its session, which a restart
 * of the session host would stop: a turn, or anything their provider still runs. An agent at work in
 * two conversations counts once. A command handed to Lervo runs outside its session and goes on. A
 * session the list no longer names, such as one left from before a reconnect, counts nothing
 * (Orin, #1027).
 */
export function agentsARestartStops(workspaces: readonly Workspace[], live: LiveSessions): number {
  const stopped = workspaces
    .flatMap(sessionsOf)
    .filter(
      ({ sessionId }) =>
        runsTurn(live.statuses[sessionId]) || runsInBackground(live.backgrounds[sessionId]),
    );
  // A session from before agents names none, and stands for its own.
  return new Set(stopped.map(({ agentId, sessionId }) => agentId ?? sessionId)).size;
}

/** A wait still open this long after its time reads as due, never as still to come. */
const DUE_AFTER_MS = 60_000;

/** When a wait starts to read as due. */
export const dueAt = (wait: SessionWait): number => Date.parse(wait.until) + DUE_AFTER_MS;
