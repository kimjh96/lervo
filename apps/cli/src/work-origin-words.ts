// The owner's words a work record comes from (ADR-0882): read from the private store of the owner's
// turns by the number of the message the record names, never from an event, which carries no text.
import {
  ownerWordsFrom,
  type OwnerTurnsKept,
  type OwnerWordsReading,
} from "@lervo/repository-knowledge-runtime";

import { messageOfItem } from "./owner-message-ids.js";

/**
 * Why the owner's words could not be shown: none kept by the number, the store did not read, or this
 * process has no reader of them.
 */
export type OriginWordsUnknown =
  "owner_words_not_kept" | "owner_words_unreadable" | "owner_words_unread";

export type OriginWords =
  | { readonly origin: string; readonly reading: OwnerWordsReading }
  | { readonly origin: string; readonly unknown: OriginWordsUnknown; readonly unreadable: number };

/** The owner's message the record names first, then what the owner wrote before it to that agent. */
export async function readOriginWords(
  root: string,
  origin: string,
  now: Date,
  kept?: OwnerTurnsKept,
): Promise<OriginWords> {
  try {
    const read = await ownerWordsFrom(root, { messageId: messageOfItem(origin), now }, kept);
    return "missing" in read
      ? {
          origin,
          unknown: read.unreadable > 0 ? "owner_words_unreadable" : "owner_words_not_kept",
          unreadable: read.unreadable,
        }
      : { origin, reading: read };
  } catch {
    return { origin, unknown: "owner_words_unreadable", unreadable: 0 };
  }
}
