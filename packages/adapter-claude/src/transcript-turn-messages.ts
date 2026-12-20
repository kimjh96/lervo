// A turn's own words and tool calls from Claude Code's transcript (ADR-0738). Claude Code writes
// each content block of an assistant message as its own line, all with the message's ID; the
// text blocks of one message are one message here. Lines of a subagent (`isSidechain`), API error
// notices, and messages Claude Code made itself (`<synthetic>`) are not the agent's words. The
// prompt that started a turn names it when no open-turn marker does.
import type { KnowledgeTurnEntry } from "@lervo/adapter-contract";

interface AssistantLine {
  type?: unknown;
  isSidechain?: unknown;
  isApiErrorMessage?: unknown;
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
    for (const block of blocks as { type?: unknown; text?: unknown; name?: unknown }[]) {
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim() !== "") {
        const at = id === null ? undefined : texts.get(id);
        if (at === undefined) {
          if (id !== null) texts.set(id, entries.length);
          entries.push({ kind: "text", text: block.text, line });
        } else {
          const joined = entries[at] as { kind: "text"; text: string; line: number };
          entries[at] = { ...joined, text: `${joined.text}\n\n${block.text}` };
        }
      } else if (block?.type === "tool_use" && typeof block.name === "string") {
        entries.push({
          kind: "tool",
          toolName: block.name,
          input: (block as { input?: unknown }).input ?? {},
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
