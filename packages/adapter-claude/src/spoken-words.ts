// What the agent says to the person before a tool call, read off one block of Claude Code's stream or
// transcript. Every reader of the agent's words asks here, so none takes thinking for words.

/** The thinking display under which Claude Code hands on what the agent says between tool calls. */
const SPOKEN_DISPLAY = "updates";

/**
 * The words of a `thinking` block that Claude Code hands on for the person, or null. The line names
 * the display: `thinking_display` in the stream, `thinkingDisplay` in the transcript. Under `updates`
 * the model's own thinking is an empty block (249,981 of them beside 35,919 with words, Claude Code
 * 2.1.358 and earlier, 2026-12-29); under any other display a block's words are its thinking.
 *
 * The API gives the text of such a block as a summary, so it tells what the agent said in words the
 * provider chose. The agent's own wording is in no record: no display hands it on.
 */
export function spokenWords(
  block: { readonly type?: unknown; readonly thinking?: unknown },
  display: unknown,
): string | null {
  if (block.type !== "thinking" || display !== SPOKEN_DISPLAY) return null;
  const words = typeof block.thinking === "string" ? block.thinking.trim() : "";
  return words === "" ? null : words;
}
