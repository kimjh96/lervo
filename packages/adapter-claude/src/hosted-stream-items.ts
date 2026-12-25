// The conversation items Claude Code's stream and transcript share: relayed peer messages,
// compaction and held-answer notices, and the placeholders that stand for a message's images.
import { ANSWER_HELD, type HostedDecodedContent } from "@lervo/adapter-contract";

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

/** The notice for a compaction: `manual` when the person ran /compact, otherwise `auto`. */
export function compacted(trigger: unknown): HostedDecodedContent {
  return {
    kind: "lervo_notice",
    code: "context_compacted",
    parameters: { trigger: trigger === "manual" ? "manual" : "auto" },
  };
}

/** The notice for a Stop hook that sent the agent on after its answer. */
export function answerHeld(): HostedDecodedContent {
  return { kind: "lervo_notice", code: ANSWER_HELD, parameters: {} };
}

/** Claude Code's placeholders for `count` images, as its terminal writes them into a prompt. */
export function imagePlaceholders(count: number): string {
  return Array.from({ length: count }, (_, index) => `[Image #${index + 1}]`).join(" ");
}
