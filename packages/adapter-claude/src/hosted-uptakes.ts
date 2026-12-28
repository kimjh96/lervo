// When Claude Code takes up work. It writes a `system` `init` line as each turn begins, also one it
// begins by itself after a background command, and with `--replay-user-messages` it repeats a
// message when it reads it, not when the message arrives: one sent during a tool call is repeated
// after the call's result and joins that turn, and one sent while the last text streams is repeated
// after that turn's `result` and starts the next (observed with Claude Code on 2026-12-25).
import { peerMessage } from "./hosted-stream-items.js";
import type { Line } from "./hosted-stream-lines.js";
import { asRecord } from "./normalization-utils.js";

export class ClaudeUptakes {
  /** The turns that ended since the uptakes were last taken. */
  private ended = 0;
  private uptakes: number[] = [];

  observe(line: Line): void {
    if (line.type === "result") this.ended += 1;
    else if (this.takesUp(line) && this.uptakes.at(-1) !== this.ended)
      this.uptakes.push(this.ended);
  }

  private takesUp(line: Line): boolean {
    if (line.type === "system") return line.subtype === "init";
    // Lervo did not give a message another session sent, so reading it takes up nothing given.
    return (
      line.type === "user" &&
      line.isReplay === true &&
      peerMessage(asRecord(line.origin)) === undefined
    );
  }

  take(): readonly number[] {
    const { uptakes } = this;
    this.uptakes = [];
    this.ended = 0;
    return uptakes;
  }
}
