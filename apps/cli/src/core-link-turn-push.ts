// The core link's side of the turns the core starts by itself (core link, "Turns the core starts").
// Before it, a turn could only ride the answer to something a session wrote, so nothing started
// while every agent was idle. It writes only to a session host that asked with `turns.watch`.
import { CommandFailure } from "./command-error-output.js";
import type { RoomDelivery } from "./room-delivery.js";

/** The most turns one `core.turns` message carries (core-link contract). */
export const PUSHED_AT_ONCE = 16;

/** How the session host says a turn went. */
export interface TurnReport {
  readonly deliveryId: string;
  readonly outcome: "written" | "returned" | "unknown";
  readonly sessionId: string | null;
  readonly code: string | null;
}

export interface WatchedSessions {
  readonly running: readonly string[];
  readonly unknown: readonly string[];
  /** The app numbers each message of the owner's. */
  readonly messageIds?: boolean;
  /** The app reads `core.notices`. */
  readonly notices?: boolean;
  /** The app reads the `work_next` line, so it shows no warning for it (ADR-0731). */
  readonly nextSteps?: boolean;
}

export interface TurnWatch {
  /** Takes a report; false when the core has no such turn. */
  reported(report: TurnReport): Promise<boolean>;
  stop(): void;
}

/**
 * Tells `push` every turn that waits now, and each later one when it is due, until stopped.
 * `sessions` says which sessions run a turn now, and of which that is not known: a turn given out
 * that runs in neither was cut off.
 */
export type WatchTurns = (
  push: (turns: readonly RoomDelivery[]) => void,
  sessions: WatchedSessions,
  /**
   * Writes another message to the app, such as lines for a conversation; false once the link stopped
   * and wrote nothing, so what could not go out can be kept for the next core.
   */
  write: (line: string) => boolean,
) => TurnWatch;

export class TurnPushLink {
  private watch: TurnWatch | null = null;
  private stopped = false;

  constructor(
    private readonly start: WatchTurns | undefined,
    private readonly write: (line: string) => void,
    /** Takes a report of a message before turns are asked for. */
    private readonly report?: (report: TurnReport) => Promise<boolean>,
  ) {}

  /** Answers `turns.watch` and `turns.report`. */
  async answer(request: Readonly<Record<string, unknown>>): Promise<object> {
    return request.kind === "turns.watch" ? this.watching(request) : this.reported(request);
  }

  /** Answers `turns.watch`; the turns that already wait may be written before the answer. */
  watching(request: Readonly<Record<string, unknown>>): object {
    const {
      running,
      unknown,
      messageIds = false,
      notices = false,
      nextSteps = false,
    } = request as unknown as WatchedSessions;
    if (this.start === undefined)
      throw new CommandFailure("command_unsupported", "This core starts no turns by itself.");
    this.watch ??= this.start(
      (turns) => this.push(turns),
      { running, unknown, messageIds, notices, nextSteps },
      (line) => {
        if (this.stopped) return false;
        this.write(line);
        return true;
      },
    );
    return {};
  }

  /** Answers `turns.report`. A `written` without its session, or another without a code, is refused. */
  async reported(request: Readonly<Record<string, unknown>>): Promise<object> {
    const { deliveryId, outcome, sessionId, code } = request as unknown as TurnReport;
    const named = outcome === "written" ? sessionId : code;
    const message = deliveryId.startsWith("msg_");
    if (typeof named !== "string" || (message && typeof sessionId !== "string"))
      throw new CommandFailure(
        "arguments_invalid",
        "A report names its session or its code, and a message's always its session.",
      );
    const report = { deliveryId, outcome, sessionId: sessionId ?? null, code: code ?? null };
    const known = await (this.watch === null && message
      ? this.report?.(report)
      : this.watch?.reported(report));
    if (known !== true) throw new CommandFailure("turn_unknown", "The core has no such turn.");
    return {};
  }

  private push(turns: readonly RoomDelivery[]): void {
    if (this.stopped) return;
    for (let at = 0; at < turns.length; at += PUSHED_AT_ONCE)
      this.write(
        JSON.stringify({ kind: "core.turns", deliveries: turns.slice(at, at + PUSHED_AT_ONCE) }),
      );
  }

  stop(): void {
    this.stopped = true;
    this.watch?.stop();
    this.watch = null;
  }
}
