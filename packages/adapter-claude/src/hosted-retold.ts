// Which agent messages of a Claude Code session Claude Code worded itself (HostedRetoldReporting):
// what the agent says before a tool call, as the full assistant line hands it on (`spokenWords`).
import { blocks, type Line } from "./hosted-stream-lines.js";
import { spokenWords } from "./spoken-words.js";

/** Messages kept until they are taken; one output chunk rarely carries more than one. */
const RETOLD_KEPT = 16;

export class ClaudeRetold {
  private texts: string[] = [];

  observe(line: Line): void {
    if (line.type !== "assistant") return;
    const words = blocks(line).flatMap((block) => spokenWords(block, line.thinking_display) ?? []);
    if (words.length > 0) this.texts = [...this.texts, ...words].slice(-RETOLD_KEPT);
  }

  take(): readonly string[] {
    const texts = this.texts;
    this.texts = [];
    return texts;
  }
}
