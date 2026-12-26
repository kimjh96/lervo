// Which agent messages of a Claude Code session ended a model answer (HostedAnswerEndReporting).
// An answer ends where the model stops with `end_turn`: on the full assistant line, or on the
// streamed `message_delta` when partial messages stream. Its last text block, with no tool use
// after it, is the message the conversation showed as the answer. Claude Code then runs its Stop
// hooks, and one may send the agent on, so an answer end is not a turn end.
import type { Line } from "./hosted-stream-lines.js";
import { blocks, text } from "./hosted-stream-lines.js";
import { asRecord } from "./normalization-utils.js";

/** Answer ends kept until they are taken; one output chunk rarely carries more than one. */
const ENDS_KEPT = 16;

export class ClaudeAnswerEnds {
  private ends: string[] = [];
  /** The message the model writes now, by the ID Claude Code gives it. */
  private messageId: string | undefined;
  /** Its last text so far, or null once a tool use or the recorded end followed it. */
  private last: string | null = null;
  /** Whether the model stopped this message with `end_turn`, and whether its end was recorded. */
  private stopped = false;
  private recorded = false;
  /** Whether a Stop hook held the recorded answer, so a second one's line says it no more. */
  private held = false;

  observe(line: Line): void {
    if (line.type === "stream_event") {
      const event = asRecord(line.event);
      if (event?.type === "message_start") this.begin(text(asRecord(event.message)?.id), true);
      if (event?.type === "message_delta" && asRecord(event.delta)?.stop_reason === "end_turn")
        this.stopped = true;
    } else if (line.type === "assistant") {
      const message = asRecord(line.message);
      this.begin(text(message?.id), false);
      for (const block of blocks(line)) {
        if (block.type === "tool_use") this.last = null;
        const value = text(block.text);
        if (block.type === "text" && value) this.last = value;
      }
      if (message?.stop_reason === "end_turn") this.stopped = true;
    } else return;
    if (!this.stopped || this.last === null) return;
    this.ends = [...this.ends, this.last].slice(-ENDS_KEPT);
    this.last = null;
    this.recorded = true;
  }

  /**
   * A line of message `id`: another message starts afresh. Without an ID, a stream's start or a
   * line after the recorded end does; a stop streamed before the full line keeps its message.
   */
  private begin(id: string | undefined, starts: boolean): void {
    const fresh = id === undefined ? starts || this.recorded : id !== this.messageId;
    if (!fresh) return;
    this.messageId = id;
    this.last = null;
    this.stopped = false;
    this.recorded = false;
    this.held = false;
  }

  /**
   * Whether `line` is a Stop hook's feedback on the answer just recorded, once for each answer.
   * Claude Code marks the line with `hook_feedback` (observed with 2.1.354 on 2026-12-25); one
   * without the mark, or with no answer before it, holds nothing.
   */
  holds(line: Line): boolean {
    if (asRecord(line.hook_feedback)?.event !== "Stop" || !this.recorded || this.held) return false;
    this.held = true;
    return true;
  }

  take(): readonly string[] {
    const ends = this.ends;
    this.ends = [];
    return ends;
  }
}
