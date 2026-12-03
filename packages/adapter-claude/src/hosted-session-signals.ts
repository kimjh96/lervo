// What a Claude Code session reports outside its conversation: the background work it left
// running, what its turn does between items, and how its turns end. Each decoded line of the main
// conversation goes to all of them; none adds a conversation item or starts a turn.
import { ClaudeBackgroundTasks } from "./hosted-background.js";
import type { Line } from "./hosted-stream-lines.js";
import { ClaudeTurnActivity } from "./hosted-turn-activity.js";
import { ClaudeTurnEnds } from "./hosted-turn-end.js";

export class ClaudeSessionSignals {
  readonly background: ClaudeBackgroundTasks;
  readonly activity = new ClaudeTurnActivity();
  readonly turnEnds: ClaudeTurnEnds;

  constructor(now: () => number) {
    this.background = new ClaudeBackgroundTasks(now);
    this.turnEnds = new ClaudeTurnEnds(now);
  }

  observe(line: Line): void {
    if (line.type === "system" && line.subtype === "background_tasks_changed")
      this.background.report(line.tasks);
    this.activity.observe(line);
    this.turnEnds.observe(line);
  }
}
