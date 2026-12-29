// Whether Claude Code rests when a turn of it ends. A message written while the last text streams, or
// as a hook ends the turn, begins the next turn after that turn's `result`, and a command that ended in
// the background begins one by itself; both run the prompt hooks first, for seconds, before the `init`
// line. Claude Code says its state in `session_state_changed` lines where the launch asks for them:
// `running` as it takes work up, before those hooks, and `idle` once nothing waits, also after a prompt
// hook refused what waited (observed with Claude Code 2.1.358 on 2026-12-29). It may say one state
// twice, and `idle` before the turn's `result`.
//
// Until it said one, as after another core replaced this decoder's inside a turn, only what was written
// tells whether another turn follows. A process launched without the state lines never says one: there
// a message that a prompt hook refused holds its turn's end until something else begins a turn.
import type { Line } from "./hosted-stream-lines.js";

/** What only a turn that runs writes, beside its `init` line. */
const OF_A_TURN = new Set(["stream_event", "assistant", "user", "control_request", "result"]);

export class ClaudeTurnRest {
  /** The state said last, or, inside a turn that began before this decoder, the one it is in. */
  private working = false;
  /** Whether this decoder heard a state, so one follows each turn's end too. */
  private says = false;
  /** Whether the turn that runs wrote something of its own, so its `result` is still to come. */
  private wrote = false;
  /** Whether a turn's end waits for what Claude Code does next. */
  private waits = false;
  /** The messages not repeated yet, oldest first, and whether the turn that runs began with them. */
  private unread: { begun: boolean }[] = [];

  /** A message is written to Claude Code; `begins`: no turn ran, so it begins one. */
  given(begins: boolean): void {
    this.unread.push({ begun: begins });
  }

  /**
   * What a line tells of the turn before it: `rests`, nothing runs any more; `works`, Claude Code took
   * work up, and an end that waited is followed by another turn. Null when it tells neither.
   */
  observe(line: Line): "rests" | "works" | null {
    const system = line.type === "system" ? line.subtype : null;
    if (system === "session_state_changed") return this.said(line.state !== "idle");
    if (system !== "init" && !OF_A_TURN.has(String(line.type))) return null;
    if (system === "init") this.begins();
    else if (line.type === "user" && line.isReplay === true) this.unread.shift();
    this.wrote = true;
    if (!this.waits) return null;
    this.waits = false;
    return "works";
  }

  /** What waits as a turn begins is of that turn, also when it is never repeated, as a command is. */
  private begins(): void {
    if (this.unread.some(({ begun }) => begun)) return;
    for (const message of this.unread) message.begun = true;
  }

  private said(working: boolean): "rests" | "works" | null {
    const before = this.working;
    this.working = working;
    this.says = true;
    if (working === before) return null;
    if (working) return "works";
    // The `result` of a turn that wrote something may come after this line, and says how it ended.
    if (!this.waits && this.wrote) return null;
    this.waits = false;
    return "rests";
  }

  /** The turn's `result` came. Answers whether its end waits for what Claude Code does next. */
  ended(): boolean {
    this.wrote = false;
    this.unread = this.unread.filter(({ begun }) => !begun);
    this.waits = this.says ? this.working : this.unread.length > 0;
    return this.waits;
  }

  /** A turn runs that began before this decoder. */
  resumed(): void {
    this.working = true;
  }
}
