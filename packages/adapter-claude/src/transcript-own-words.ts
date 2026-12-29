// What the agent itself wrote on one line of a Claude transcript: what it said, and the arguments of
// the calls it made, whole. Lines of a subagent (`isSidechain`) are not the agent's, and what a tool
// or a person answered is not what the agent wrote, nor is the model's thinking.

import { spokenWords } from "./spoken-words.js";

/** Every text inside a call's arguments, however deep. */
function texts(value: unknown, found: string[]): void {
  if (typeof value === "string") found.push(value);
  else if (typeof value === "object" && value !== null)
    for (const inner of Object.values(value)) texts(inner, found);
}

/** The texts the agent wrote on `line`, in order; none for any other line. */
export function claudeOwnWords(line: string): string[] {
  // Most of a transcript's bytes are results and request logs, which need no parsing to be passed by.
  if (!line.includes('"assistant"')) return [];
  let record: {
    type?: unknown;
    isSidechain?: unknown;
    thinkingDisplay?: unknown;
    message?: { content?: unknown } | null;
  };
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return [];
  }
  const content = record?.message?.content;
  if (record?.type !== "assistant" || record.isSidechain === true || !Array.isArray(content))
    return [];
  const found: string[] = [];
  for (const block of content as readonly ({
    type?: unknown;
    text?: unknown;
    thinking?: unknown;
    input?: unknown;
  } | null)[]) {
    const spoken = block === null ? null : spokenWords(block, record.thinkingDisplay);
    if (spoken !== null) found.push(spoken);
    if (block?.type === "text" && typeof block.text === "string") found.push(block.text);
    if (block?.type === "tool_use") texts(block.input, found);
  }
  return found;
}
