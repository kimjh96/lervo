// ADR-0921: the end of what a failed verification command printed, short enough for a health line.
import { stripVTControlCharacters } from "node:util";

import { redactDiagnosticText } from "@lervo/event-contract";

/** The bound of one stream's excerpt, so that it fits the health section beside the stop line. */
const MAXIMUM_EXCERPT_BYTES = 160;
/** How much of a stream's end is read for it; a command can print up to its suite's limit. */
const READ_TAIL_BYTES = 16 * 1024;
const LINE_SEPARATOR = " | ";

const byteLength = (text: string): number => Buffer.byteLength(text);

function cutToBytes(line: string): string {
  if (byteLength(line) <= MAXIMUM_EXCERPT_BYTES) return line;
  let kept = "";
  for (const character of line) {
    if (byteLength(kept + character) > MAXIMUM_EXCERPT_BYTES - byteLength("…")) break;
    kept += character;
  }
  return `${kept}…`;
}

/**
 * The text of the stream's last bytes. What the read cut at the front is dropped, up to the next
 * line, or up to the next word when there is no other line, so that no half credential is left.
 */
function tailText(bytes: Uint8Array): string {
  const start = Math.max(0, bytes.byteLength - READ_TAIL_BYTES);
  const text = stripVTControlCharacters(new TextDecoder().decode(bytes.subarray(start)));
  if (start === 0) return text;
  const wholeLines = text.replace(/^[^\n]*\n?/u, "");
  return wholeLines.trim().length > 0 ? wholeLines : `… ${text.replace(/^\S*/u, "").trim()}`;
}

function messageLines(text: string): string[] {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  // Programs indent the detail of a message, such as stack frames, below the message itself.
  const messages = lines.filter((line) => /^\S/u.test(line));
  return messages.length > 0 ? messages : lines;
}

/**
 * The last lines of one output stream that fit the bound, redacted and joined into one line. A last
 * line longer than the bound keeps its start. Empty when the command printed nothing there.
 */
export function verificationOutputExcerpt(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const lines = redactDiagnosticText(
    messageLines(tailText(bytes)).join("\n"),
    Number.MAX_SAFE_INTEGER,
  ).split(LINE_SEPARATOR);
  let excerpt = cutToBytes(lines.pop() ?? "");
  for (const line of lines.reverse()) {
    const longer = `${line}${LINE_SEPARATOR}${excerpt}`;
    if (byteLength(longer) > MAXIMUM_EXCERPT_BYTES) break;
    excerpt = longer;
  }
  return excerpt;
}
