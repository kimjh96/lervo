// What a Claude Code session reports outside its conversation: the background work it left
// running and what its turn does between items. Each decoded line of the main conversation goes
// to both; neither adds a conversation item or starts a turn.
import { ClaudeBackgroundTasks } from "./hosted-background.js";
import type { Line } from "./hosted-stream-lines.js";
import { ClaudeTurnActivity } from "./hosted-turn-activity.js";

export class ClaudeSessionSignals {
  readonly background: ClaudeBackgroundTasks;
  readonly activity = new ClaudeTurnActivity();

  constructor(now: () => number) {
    this.background = new ClaudeBackgroundTasks(now);
  }

  observe(line: Line): void {
    if (line.type === "system" && line.subtype === "background_tasks_changed")
      this.background.report(line.tasks);
    this.activity.observe(line);
  }
}
