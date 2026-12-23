// ADR-0921: the end of what a failed verification command printed, short enough for a health line.
import { stripVTControlCharacters } from "node:util";

import { cutDiagnosticText, redactDiagnosticText } from "@lervo/event-contract";

/** The bound of one stream's excerpt. The health section shortens it further when it must. */
const MAXIMUM_EXCERPT_BYTES = 160;
/** How much of a stream's end is read for it; a command can print up to its suite's limit. */
const READ_TAIL_BYTES = 16 * 1024;
const LINE_SEPARATOR = " | ";

const byteLength = (text: string): number => Buffer.byteLength(text);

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

const redacted = (lines: string[]): string =>
  redactDiagnosticText(lines.join("\n"), Number.MAX_SAFE_INTEGER);

/**
 * The messages of a stream, and the detail below its last message. Programs indent the detail of a
 * message, such as stack frames or the files it is about, below the message itself.
 */
function messagesAndDetail(text: string): { messages: string; detail: string } {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  const isMessage = (line: string) => /^\S/u.test(line);
  const last = lines.findLastIndex(isMessage);
  if (last === -1) return { messages: redacted(lines), detail: "" };
  const messageLines = lines.filter(isMessage);
  const messages = redacted(messageLines);
  // Redacted together, so that a secret which starts in a message and goes on below it stays hidden.
  const whole = redacted([...messageLines, ...lines.slice(last + 1)]);
  return { messages, detail: whole.startsWith(messages) ? whole.slice(messages.length) : "" };
}

/**
 * The last messages of one output stream that fit the bound, redacted and joined into one line, and
 * then as much of the last one's detail as still fits. A last message longer than the bound keeps
 * its start. Empty when the command printed nothing there.
 */
export function verificationOutputExcerpt(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const { messages, detail } = messagesAndDetail(tailText(bytes));
  const lines = messages.split(LINE_SEPARATOR);
  let excerpt = cutDiagnosticText(lines.pop() ?? "", MAXIMUM_EXCERPT_BYTES);
  for (const line of lines.reverse()) {
    const longer = `${line}${LINE_SEPARATOR}${excerpt}`;
    if (byteLength(longer) > MAXIMUM_EXCERPT_BYTES) break;
    excerpt = longer;
  }
  return cutDiagnosticText(`${excerpt}${detail}`, MAXIMUM_EXCERPT_BYTES);
}
