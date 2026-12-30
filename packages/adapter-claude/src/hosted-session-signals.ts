// What a Claude Code session reports outside its conversation: the background work it left
// running, what its turn does between items, which messages ended an answer or were worded by
// Claude Code, when it takes up work, and how its turns end. Each decoded line of the main conversation goes to all of them; none adds a conversation
// item or starts a turn.
import { ClaudeAnswerEnds } from "./hosted-answer-ends.js";
import { ClaudeBackgroundTasks } from "./hosted-background.js";
import type { Line } from "./hosted-stream-lines.js";
import { ClaudeRetold } from "./hosted-retold.js";
import { ClaudeTurnActivity } from "./hosted-turn-activity.js";
import { ClaudeTurnEnds } from "./hosted-turn-end.js";
import { ClaudeUptakes } from "./hosted-uptakes.js";

export class ClaudeSessionSignals {
  readonly background: ClaudeBackgroundTasks;
  readonly activity = new ClaudeTurnActivity();
  readonly turnEnds: ClaudeTurnEnds;
  readonly answerEnds = new ClaudeAnswerEnds();
  readonly retold = new ClaudeRetold();
  readonly uptakes = new ClaudeUptakes();

  constructor(now: () => number) {
    this.background = new ClaudeBackgroundTasks(now);
    this.turnEnds = new ClaudeTurnEnds(now);
  }

  observe(line: Line): void {
    this.background.observe(line);
    this.activity.observe(line);
    this.turnEnds.observe(line);
    this.answerEnds.observe(line);
    this.retold.observe(line);
    this.uptakes.observe(line);
  }
}
