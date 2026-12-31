// Which agent messages of a Claude Code session Claude Code worded itself (HostedRetoldReporting):
// what the agent says before a tool call, as the full assistant line hands it on (`spokenWords`).
import { blocks, type Line } from "./hosted-stream-lines.js";
import { spokenWords } from "./spoken-words.js";

export class ClaudeRetold {
  private texts: string[] = [];

  observe(line: Line): void {
    if (line.type !== "assistant") return;
    for (const block of blocks(line)) {
      const words = spokenWords(block, line.thinking_display);
      if (words !== null) this.texts.push(words);
    }
  }

  take(): readonly string[] {
    const texts = this.texts;
    this.texts = [];
    return texts;
  }
}
