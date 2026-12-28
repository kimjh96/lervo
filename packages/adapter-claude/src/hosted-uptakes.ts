// When Claude Code takes up work. It writes a `system` `init` line as each turn begins, also one it
// begins by itself after a background command, and with `--replay-user-messages` it repeats a
// message when it reads it, not when the message arrives: one sent during a tool call is repeated
// after the call's result and joins that turn, and one sent while the last text streams is repeated
// after that turn's `result` and starts the next (observed with Claude Code on 2026-12-25). Between
// that `result` and the next `init` run the prompt hooks, for seconds, and nothing says that a turn
// has begun: only the message that was written and not repeated does (observed on 2026-12-29).
import { peerMessage } from "./hosted-stream-items.js";
import { blocks, text, type Line } from "./hosted-stream-lines.js";
import { asRecord } from "./normalization-utils.js";

/** The text of a repeated message, as it was written: its first block, before any image. */
function replayedText(line: Line): string {
  const content = asRecord(line.message)?.content;
  return typeof content === "string" ? content : (text(blocks(line)[0]?.text) ?? "");
}

export class ClaudeUptakes {
  /** The turns that ended since the uptakes were last taken. */
  private ended = 0;
  private uptakes: number[] = [];
  /** The messages written that Claude Code did not repeat yet, and whether its turn began since. */
  private unread: { readonly text: string; begun: boolean }[] = [];

  /** A message is written to Claude Code with this text; `begins`: no turn ran, so it begins one. */
  wrote(text: string, begins: boolean): void {
    this.unread.push({ text, begun: begins });
  }

  /** Whether a message waits that no turn so far was begun with or read: Claude Code begins one. */
  leavesUnread(): boolean {
    return this.unread.length > 0;
  }

  observe(line: Line): void {
    this.reads(line);
    if (line.type === "result") this.ended += 1;
    else if (this.takesUp(line) && this.uptakes.at(-1) !== this.ended)
      this.uptakes.push(this.ended);
  }

  private reads(line: Line): void {
    // What waits as Claude Code begins a turn by itself is of that turn, also when it is repeated
    // otherwise, as a command is.
    if (line.type === "system" && line.subtype === "init") {
      if (this.unread.some(({ begun }) => begun)) return;
      for (const message of this.unread) message.begun = true;
    } else if (line.type === "result") this.unread = this.unread.filter(({ begun }) => !begun);
    else if (line.type === "user" && line.isReplay === true) this.repeated(replayedText(line));
  }

  /** Several messages that waited together are repeated as one. */
  private repeated(said: string): void {
    const same = this.unread.findIndex(({ text }) => text === said);
    if (same >= 0) this.unread.splice(same, 1);
    else this.unread = this.unread.filter(({ text }) => !said.includes(text));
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
