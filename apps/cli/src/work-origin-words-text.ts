// What a work call shows of the owner's words its work comes from (ADR-0882): the message first,
// then what the owner wrote before it in that conversation, each with its time, and what is left out.
import { originUnknown, type WorkRecord } from "@lervo/repository-knowledge";

import { CALL_MARK as MARK, messageOf } from "./work-call-forms.js";
import type { OriginWords, OriginWordsUnknown } from "./work-origin-words.js";

/** ADR-0882: the most distinct messages one call shows the owner's words of. */
export const MAXIMUM_ORIGINS_SHOWN = 3;

const UNKNOWN: Record<OriginWordsUnknown, string> = {
  owner_words_not_kept:
    "no kept message has this number; Lervo keeps the owner's words seven days, the newest 256",
  owner_words_unreadable: "the kept words did not read",
  owner_words_unread: "this process has no reader of the owner's words",
};

/** One message of the owner's, with the records of the call that come from it. */
interface OriginOfRecords {
  readonly origin: string;
  readonly records: readonly string[];
}

/** Where the records of one call come from, each record in one of the three. */
interface CallOrigins {
  readonly shown: readonly OriginOfRecords[];
  readonly left: readonly OriginOfRecords[];
  /** The records an agent gave that name no message (ADR-0993). */
  readonly unknown: readonly string[];
}

/** The distinct messages the records come from, the called record's first. */
export function originsOf(records: readonly WorkRecord[]): CallOrigins {
  const byOrigin = new Map<string, string[]>();
  for (const { origin, itemId } of records)
    if (origin !== undefined) byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), itemId]);
  const origins = [...byOrigin].map(([origin, from]) => ({ origin, records: from }));
  return {
    shown: origins.slice(0, MAXIMUM_ORIGINS_SHOWN),
    left: origins.slice(MAXIMUM_ORIGINS_SHOWN),
    unknown: records.filter(originUnknown).map(({ itemId }) => itemId),
  };
}

function oneText(words: OriginWords, records: readonly string[]): string {
  const from = records.join(", ");
  const message = messageOf(words.origin);
  if ("unknown" in words)
    return `${MARK} ${words.unknown}: Lervo could not show the owner's words behind ${from} (${message}): ${UNKNOWN[words.unknown]}.`;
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
    `${MARK} The owner's words behind ${from}, newest first; the first is the message that started it:`,
    ...said,
    ...(left.length === 0 ? [] : [`Not shown: ${left.join("; ")}.`]),
  ].join("\n");
}

/** ADR-0993: what a call says of the records whose message nobody named. */
const originUnknownText = (records: readonly string[]): string =>
  `${MARK} owner_words_origin_unknown: Lervo does not know which of the owner's messages is behind ${records.join(", ")}, because no message is named there. Take no other message of the owner's for it.`;

/** One block of a call: with `words`, the owner's words of that message and not only a note on them. */
export interface OriginBlock {
  readonly text: string;
  readonly words?: OriginOfRecords;
}

/**
 * The blocks a call shows: the records of no known message, then one per message. Each names its
 * records, so words of a result are never read as the called work's (Nari on #2516).
 */
export function originWordsBlocks(
  { shown, left, unknown }: CallOrigins,
  words: readonly OriginWords[],
): readonly OriginBlock[] {
  return [
    ...(unknown.length === 0 ? [] : [{ text: originUnknownText(unknown) }]),
    ...words.map((read, index) => ({
      text: oneText(read, shown[index]!.records),
      ...("unknown" in read ? {} : { words: shown[index]! }),
    })),
    ...(left.length === 0
      ? []
      : [
          {
            text: `${MARK} ${left.length} more of the owner's messages are not shown, behind ${left.flatMap(({ records }) => records).join(", ")}.`,
          },
        ]),
  ];
}
