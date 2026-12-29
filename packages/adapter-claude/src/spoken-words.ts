// What the agent says to the person before a tool call, read off one block of Claude Code's stream or
// transcript. Every reader of the agent's words asks here, so none takes thinking for words.
//
// Claude Code words these itself. On 2026-12-28 and 29 the lervo agents, told to write one Korean
// register, wrote another in 0 of 5,066 text blocks before a call, and 618 of 2,005 of these blocks
// had it. They say what the agent said, not how, so nothing may judge the agent's wording by them.

/** The thinking display under which Claude Code hands on what the agent says between tool calls. */
const SPOKEN_DISPLAY = "updates";

/**
 * The words of a `thinking` block that Claude Code hands on for the person, or null. The line names
 * the display: `thinking_display` in the stream, `thinkingDisplay` in the transcript. Under `updates`
 * the model's own thinking is an empty block (249,981 of them beside 35,919 with words, Claude Code
 * 2.1.358 and earlier, 2026-12-29); under any other display a block's words are its thinking.
 */
export function spokenWords(
  block: { readonly type?: unknown; readonly thinking?: unknown },
  display: unknown,
): string | null {
  if (block.type !== "thinking" || display !== SPOKEN_DISPLAY) return null;
  const words = typeof block.thinking === "string" ? block.thinking.trim() : "";
  return words === "" ? null : words;
}
