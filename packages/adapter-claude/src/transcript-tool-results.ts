// A turn's tool calls with their results from Claude Code's transcript (ADR-0761). Claude Code
// writes a tool call as a `tool_use` block of an assistant line, with an `id`, and its result as a
// `tool_result` block of a later `user` line that names that `id` as `tool_use_id`. A subagent's
// lines (`isSidechain`) are not the agent's. A call a `PreToolUse` hook refused is recorded as an
// error result whose text starts with `PreToolUse:<tool> hook error:`; a call the user or a
// permission rule refused is recorded with Claude Code's refusal text. Neither ran. Claude Code marks
// every error result, a refusal or a call that ran and failed, with `is_error`.
import type { KnowledgeTurnToolResult } from "@lervo/adapter-contract";

interface TranscriptLine {
  type?: unknown;
  isSidechain?: unknown;
  timestamp?: unknown;
  cwd?: unknown;
  message?: { content?: unknown };
}

interface ToolUse {
  readonly toolName: string;
  readonly input: unknown;
  readonly workingDirectory: string | null;
  readonly calledAt: string | null;
}

/** The starts of the result texts with which Claude Code records a call that never ran. */
const NOT_RUN = [
  /^PreToolUse:[^\n]* hook error:/u,
  /^The user doesn't want to proceed with this tool use\./u,
  /^Permission to use [^\n]* has been denied/u,
];

function transcriptLine(line: string): TranscriptLine | null {
  if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) return null;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (record === null || typeof record !== "object") return null;
  const read = record as TranscriptLine;
  return read.isSidechain === true ? null : read;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function blocks(record: TranscriptLine): Record<string, unknown>[] {
  const content = record.message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block): block is Record<string, unknown> => block !== null && typeof block === "object",
  );
}

/** A result's text: a string as written, or its text parts joined by newlines. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part !== null && typeof part === "object" && (part as { type?: unknown }).type === "text"
        ? String((part as { text?: unknown }).text ?? "")
        : "",
    )
    .filter((part) => part !== "")
    .join("\n");
}

/**
 * A reader of one turn's stretch, given in parts of whole lines: each part returns the calls it
 * answers. A call not yet answered is kept for a later part.
 */
export function claudeTurnToolResultReader(): (
  transcriptLines: readonly string[],
) => KnowledgeTurnToolResult[] {
  const calls = new Map<string, ToolUse>();
  return (transcriptLines) => readLines(transcriptLines, calls);
}

function readLines(
  transcriptLines: readonly string[],
  calls: Map<string, ToolUse>,
): KnowledgeTurnToolResult[] {
  const results: KnowledgeTurnToolResult[] = [];
  for (const line of transcriptLines) {
    const record = transcriptLine(line);
    if (record === null) continue;
    const at = text(record.timestamp);
    if (record.type === "assistant") {
      for (const block of blocks(record)) {
        const id = text(block.id);
        const name = text(block.name);
        if (block.type !== "tool_use" || id === null || name === null) continue;
        calls.set(id, {
          toolName: name,
          input: block.input ?? {},
          workingDirectory: text(record.cwd),
          calledAt: at,
        });
      }
    } else if (record.type === "user") {
      for (const block of blocks(record)) {
        const id = text(block.tool_use_id);
        const call = id === null ? undefined : calls.get(id);
        if (block.type !== "tool_result" || call === undefined) continue;
        calls.delete(id as string);
        const output = resultText(block.content);
        const refused = block.is_error === true && NOT_RUN.some((start) => start.test(output));
        results.push({
          ...call,
          output,
          ran: !refused,
          error: block.is_error === true,
          answeredAt: at,
        });
      }
    }
  }
  return results;
}
