// A turn's own words and tool calls from Claude Code's transcript (ADR-0738). Claude Code writes
// each content block of an assistant message as its own line, all with the message's ID; the
// text blocks of one message are one message here. What the agent says before a tool call is a
// `thinking` block (`spokenWords`), and as much a message. Lines of a subagent (`isSidechain`), API error
// notices, and messages Claude Code made itself (`<synthetic>`) are not the agent's words. The
// prompt that started a turn names it when no open-turn marker does.
import type { KnowledgeTurnEntry } from "@lervo/adapter-contract";

import { spokenWords } from "./spoken-words.js";

interface AssistantLine {
  type?: unknown;
  isSidechain?: unknown;
  isApiErrorMessage?: unknown;
  thinkingDisplay?: unknown;
  message?: { id?: unknown; model?: unknown; content?: unknown };
}

function assistantLine(line: string): AssistantLine | null {
  if (!line.includes('"assistant"')) return null;
  let record: AssistantLine;
  try {
    record = JSON.parse(line) as AssistantLine;
  } catch {
    return null;
  }
  if (record.type !== "assistant" || record.isSidechain === true) return null;
  if (record.isApiErrorMessage === true || record.message?.model === "<synthetic>") return null;
  return record;
}

interface Block {
  type?: unknown;
  text?: unknown;
  thinking?: unknown;
  name?: unknown;
  input?: unknown;
}

/** The words `block` says to the person, or null when it is anything else. */
function wordsOf(block: Block | null, display: unknown): string | null {
  if (block?.type === "text" && typeof block.text === "string" && block.text.trim() !== "")
    return block.text;
  return block === null ? null : spokenWords(block, display);
}

export function claudeTurnMessages(transcriptLines: readonly string[]): KnowledgeTurnEntry[] {
  const entries: KnowledgeTurnEntry[] = [];
  /** The text entry of each message ID, so later blocks of the same message join it. */
  const texts = new Map<string, number>();
  for (const [line, text] of transcriptLines.entries()) {
    const record = assistantLine(text);
    if (record === null) continue;
    const id = typeof record.message?.id === "string" ? record.message.id : null;
    const content = record.message?.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks as Block[]) {
      const words = wordsOf(block, record.thinkingDisplay);
      if (words !== null) {
        const at = id === null ? undefined : texts.get(id);
        if (at === undefined) {
          if (id !== null) texts.set(id, entries.length);
          entries.push({ kind: "text", text: words, line });
        } else {
          const joined = entries[at] as { kind: "text"; text: string; line: number };
          entries[at] = { ...joined, text: `${joined.text}\n\n${words}` };
        }
      } else if (block?.type === "tool_use" && typeof block.name === "string") {
        entries.push({
          kind: "tool",
          toolName: block.name,
          input: block.input ?? {},
          line,
        });
      }
    }
  }
  return entries;
}

interface UserLine {
  type?: unknown;
  isSidechain?: unknown;
  isMeta?: unknown;
  isCompactSummary?: unknown;
  turnPromptId?: unknown;
  promptId?: unknown;
  uuid?: unknown;
  message?: { content?: unknown };
}

/**
 * The prompt ID of a line that starts a turn. Claude Code records a prompt as a `user` line with
 * `turnPromptId`, equal to its `promptId`; a tool result, a hook's feedback (`isMeta`), and a
 * compaction summary are `user` lines too, and the summary carries a `turnPromptId` of its own. A
 * transcript older than `turnPromptId` names the prompt by `promptId`, or by the line's `uuid`.
 */
export function claudeTurnPrompt(line: string): string | null {
  if (!line.includes('"user"')) return null;
  let record: UserLine;
  try {
    record = JSON.parse(line) as UserLine;
  } catch {
    return null;
  }
  if (record === null || typeof record !== "object" || record.type !== "user") return null;
  if (record.isSidechain === true || record.isMeta === true || record.isCompactSummary === true)
    return null;
  const content = record.message?.content;
  const blocks: unknown[] = Array.isArray(content) ? content : [content];
  if (
    !blocks.some(
      (block) =>
        (typeof block === "string" && block.trim() !== "") ||
        (typeof block === "object" &&
          block !== null &&
          (block as { type?: unknown }).type !== "tool_result"),
    )
  )
    return null;
  for (const id of [record.turnPromptId, record.promptId, record.uuid])
    if (typeof id === "string" && id !== "") return id;
  return null;
}
