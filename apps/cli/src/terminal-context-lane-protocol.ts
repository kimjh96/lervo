// ADR-0677: the messages a context server and its lanes exchange over the lane's IPC channel. The
// server (terminal-context-lanes.ts) and the lane (terminal-context-lane.ts) both speak it, so its
// shape changes only when the two sides agree on a new message, never with either side's policy.
import type { TerminalContextKind, TerminalContextRequest } from "./terminal-context-request.js";
import {
  terminalContextPhaseReport,
  type TerminalContextPhaseReport,
} from "./terminal-context-holding.js";

/** What a lane sends the server that owns it. */
export type TerminalContextLaneMessage =
  | { type: "ready" }
  /** The answer to `holding` question `query`: what the lane holds, or `null` for nothing. */
  | { type: "holding"; query: number; report: TerminalContextPhaseReport | null }
  /** The lane holds connection `id`, which the server passed it; the server may close its copy. */
  | { type: "received"; id: number }
  /** The lane holds no request any more: the last one drained, or its client left. */
  | { type: "idle" }
  | { type: "served"; kind: TerminalContextKind; launcher?: string }
  /**
   * How long the provider waited for a request the lane took; null when unknown. With a known
   * time, the client's part before it connected (`onTimed`).
   */
  | {
      type: "timed";
      kind: TerminalContextKind;
      milliseconds: number | null;
      clientMilliseconds?: number;
    };

/**
 * What the server sends a lane. The request's connection travels with `request`, under an `id`
 * the later messages name. `released` says the server closed its own copy of that connection, and
 * carries any bytes it read meanwhile. `cancel` says the client left before the lane held the
 * connection: the lane drops it. `holding` asks what the lane holds, for a busy decline.
 */
export type TerminalContextLaneCommand =
  | { type: "request"; id: number; request: TerminalContextRequest; rest: string }
  | { type: "released"; id: number; rest: string }
  | { type: "cancel"; id: number }
  | { type: "holding"; query: number }
  | { type: "finish" };

const KINDS = new Set(["prompt", "stop", "tool"]);

/** A lane's message as the server reads it off the channel; null for anything it does not know. */
export function parseTerminalContextLaneMessage(value: unknown): TerminalContextLaneMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  if (message.type === "ready" || message.type === "idle") return { type: message.type };
  if (message.type === "received")
    return typeof message.id === "number" ? { type: "received", id: message.id } : null;
  if (message.type === "holding") {
    if (typeof message.query !== "number") return null;
    if (message.report === null) return { type: "holding", query: message.query, report: null };
    const report = terminalContextPhaseReport(message.report);
    return report === null ? null : { type: "holding", query: message.query, report };
  }
  if (typeof message.kind !== "string" || !KINDS.has(message.kind)) return null;
  const kind = message.kind as TerminalContextKind;
  if (message.type === "served")
    return typeof message.launcher === "string"
      ? { type: "served", kind, launcher: message.launcher }
      : { type: "served", kind };
  if (message.type !== "timed") return null;
  if (message.milliseconds === null && message.clientMilliseconds === undefined)
    return { type: "timed", kind, milliseconds: null };
  if (typeof message.milliseconds !== "number") return null;
  if (message.clientMilliseconds === undefined)
    return { type: "timed", kind, milliseconds: message.milliseconds };
  return typeof message.clientMilliseconds === "number"
    ? {
        type: "timed",
        kind,
        milliseconds: message.milliseconds,
        clientMilliseconds: message.clientMilliseconds,
      }
    : null;
}
