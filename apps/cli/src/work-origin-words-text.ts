// What a work call shows of the owner's words its work comes from (ADR-0882): the message first,
// then what the owner wrote before it in that conversation, each with its time, and what is left out.
import type { WorkRecord } from "@lervo/repository-knowledge";

import type { OriginWords, OriginWordsUnknown } from "./work-origin-words.js";

const MARK = "[Lervo room]";

/** ADR-0882: the most distinct messages one call shows the owner's words of. */
export const MAXIMUM_ORIGINS_SHOWN = 3;

const UNKNOWN: Record<OriginWordsUnknown, string> = {
  owner_words_not_kept:
    "no kept message has this number; Lervo keeps the owner's words seven days, the newest 256",
  owner_words_unreadable: "the kept words did not read",
  owner_words_unread: "this process has no reader of the owner's words",
};

/** The distinct messages the records come from, the called record's first. */
export function originsOf(records: readonly WorkRecord[]): {
  readonly shown: readonly string[];
  readonly left: number;
} {
  const origins = [
    ...new Set(records.flatMap(({ origin }) => (origin === undefined ? [] : [origin]))),
  ];
  return {
    shown: origins.slice(0, MAXIMUM_ORIGINS_SHOWN),
    left: Math.max(0, origins.length - MAXIMUM_ORIGINS_SHOWN),
  };
}

function oneText(words: OriginWords): string {
  const message = words.origin.replace(/^pli_/u, "msg_");
  if ("unknown" in words)
    return `${MARK} Lervo could not show the owner's words this work comes from (${message}, ${words.unknown}): ${UNKNOWN[words.unknown]}.`;
  const { turns, beyondBound, unreadable, unaddressed } = words.reading;
  const said = turns.map(
    ({ saidAt, words: text, cut }, index) =>
      `- ${index === 0 ? `${message}, ` : ""}said ${saidAt}:\n${text.trim()}${cut > 0 ? `\n(${cut} more characters not shown)` : ""}`,
  );
  const left = [
    beyondBound > 0 ? `${beyondBound} earlier beyond the bound` : null,
    unreadable > 0 ? `${unreadable} kept that did not read` : null,
    unaddressed > 0 ? `${unaddressed} kept without the agent they went to` : null,
  ].filter((part) => part !== null);
  return [
    `${MARK} The owner's words this work comes from, newest first; the first is the message it started from:`,
    ...said,
    ...(left.length === 0 ? [] : [`Not shown: ${left.join("; ")}.`]),
  ].join("\n");
}

/** ADR-0992: what a call says when nobody named the message the called record comes from. */
const ORIGIN_UNKNOWN = `${MARK} Lervo does not know which of the owner's messages this work comes from (owner_words_origin_unknown): its record names none. Take no other message of the owner's for it.`;

/** Whether the called record is work an agent gave that names no message of the owner's. */
export const originUnknown = (record: WorkRecord): boolean =>
  record.origin === undefined && record.requester.kind === "agent" && record.question !== true;

/** The lines a call shows, one block per message, and how many messages it leaves out. */
export function originWordsText(
  words: readonly OriginWords[],
  left: number,
  unknown: boolean,
): string | null {
  const blocks = [...(unknown ? [ORIGIN_UNKNOWN] : []), ...words.map(oneText)];
  if (blocks.length === 0) return null;
  if (left > 0) blocks.push(`${MARK} ${left} more messages this work comes from are not shown.`);
  return blocks.join("\n\n");
}
