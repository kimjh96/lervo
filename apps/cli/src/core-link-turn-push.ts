// The core link's side of the turns the core starts by itself (core link, "Turns the core starts").
// Before it, a turn could only ride the answer to something a session wrote, so nothing started
// while every agent was idle. It writes only to a session host that asked with `turns.watch`.
import { CommandFailure } from "./command-error-output.js";
import type { RoomDelivery } from "./room-delivery.js";

/** The most turns one `core.turns` message carries (core-link contract). */
export const PUSHED_AT_ONCE = 16;

/** Tells `push` every turn that waits now, and each later one when it is due, until stopped. */
export type WatchTurns = (push: (turns: readonly RoomDelivery[]) => void) => { stop(): void };

export class TurnPushLink {
  private watch: { stop(): void } | null = null;
  private stopped = false;

  constructor(
    private readonly start: WatchTurns | undefined,
    private readonly write: (line: string) => void,
  ) {}

  /** Answers `turns.watch`; the turns that already wait may be written before the answer. */
  watching(): object {
    if (this.start === undefined)
      throw new CommandFailure("command_unsupported", "This core starts no turns by itself.");
    this.watch ??= this.start((turns) => this.push(turns));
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
