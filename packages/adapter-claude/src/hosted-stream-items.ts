// The conversation items Claude Code's stream and transcript share: relayed peer messages, what the
// agent says before a tool call, compaction notices, and the placeholders that stand for a message's images.
import type { HostedDecodedContent } from "@lervo/adapter-contract";

import { text, type Line } from "./hosted-stream-lines.js";

/** Where Claude Code appends a notice of its own to a relayed message's body. */
const RELAY_NOTICE = "\n\n<artifact-content-authored-by-others/>";

/**
 * A message another session sent, from a user line's `origin`: Claude Code marks one with `kind:
 * "peer"`, the sender's session name, and the message's body.
 */
export function peerMessage(origin: Line | undefined): HostedDecodedContent | undefined {
  if (origin?.kind !== "peer") return undefined;
  const body = text(origin.body);
  if (body === undefined) return undefined;
  const cut = body.indexOf(RELAY_NOTICE);
  const from = text(origin.name)?.trim();
  return {
    kind: "peer_message",
    from: (from === undefined || from.length === 0 ? "another session" : from).slice(0, 128),
    text: (cut === -1 ? body : body.slice(0, cut)).trim(),
  };
}

/** The thinking display under which Claude Code hands on what the agent says between tool calls. */
const SPOKEN_DISPLAY = "updates";

/**
 * What the agent said to the person before a tool call. Claude Code hands these words on as a
 * `thinking` block and names the display on the line: `thinking_display` in the stream,
 * `thinkingDisplay` in the transcript. Under `updates` the model's own thinking is an empty block
 * (249,981 of them beside 35,919 with words, Claude Code 2.1.358 and earlier, 2026-12-29); under
 * any other display a block's words are its thinking, which the conversation does not show.
 */
export function spokenUpdate(block: Line, display: unknown): HostedDecodedContent | undefined {
  if (block.type !== "thinking" || display !== SPOKEN_DISPLAY) return undefined;
  const words = text(block.thinking)?.trim();
  return words ? { kind: "agent_message", text: words } : undefined;
}

/** The notice for a compaction: `manual` when the person ran /compact, otherwise `auto`. */
export function compacted(trigger: unknown): HostedDecodedContent {
  return {
    kind: "lervo_notice",
    code: "context_compacted",
    parameters: { trigger: trigger === "manual" ? "manual" : "auto" },
  };
}

/** Claude Code's placeholders for `count` images, as its terminal writes them into a prompt. */
export function imagePlaceholders(count: number): string {
  return Array.from({ length: count }, (_, index) => `[Image #${index + 1}]`).join(" ");
}
