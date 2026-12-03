// Reading Claude Code's `stream-json` lines: a line as a record, a string field, and the content
// blocks of a message line.
import { asRecord } from "./normalization-utils.js";

export type Line = Record<string, unknown>;

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function blocks(line: Line): Line[] {
  const content = asRecord(line.message)?.content;
  return Array.isArray(content)
    ? content.map(asRecord).filter((block): block is Line => block !== undefined)
    : [];
}

/** The text of a user message Claude Code repeated. */
export function replayedText(line: Line): string {
  const content = asRecord(line.message)?.content;
  return (
    text(content) ??
    blocks(line)
      .map((block) => text(block.text) ?? "")
      .join("")
  );
}
