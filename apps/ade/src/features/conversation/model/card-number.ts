// The number a reply card's content will be sent with (Lervo ADE sessions, "Between two places"),
// stored beside it from its first save on.
import type { Drafts } from "../../../ports";
import { recordedFiles } from "./kept-files";
import { recordedImages } from "./kept-images";
import { newMessageNumber } from "./message-number";

export interface CardNumber {
  readonly messageId: string;
  /** When the card took it: no message with this number is older. */
  readonly drawnAtMs: number;
}

/** What a card holds, as stored. */
export interface CardRecord {
  readonly words: string;
  /** Where its images are stored. */
  readonly images: readonly string[];
  /** The paths of its files. */
  readonly files: readonly string[];
}

/** Where the number of `key`'s card is stored: the number, when it was drawn, and a digest. */
const numberPlace = (key: string) => `${key}\u0000number`;
const NUMBER = /^(msg_[0-9a-f]{24}) (\d+) ([0-9a-f]+)$/u;

/** What the card under `key` holds, or null when that is nothing. */
export function cardRecord(drafts: Drafts, key: string): CardRecord | null {
  const words = drafts.read(key);
  const images = recordedImages(drafts, key);
  const files = recordedFiles(drafts, key).map(({ path }) => path);
  return words.trim() === "" && images.length + files.length === 0
    ? null
    : { words, images, files };
}

/** The 32-bit FNV-1a hash's start and factor. */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** Tells one content from another. It notices a change and protects nothing. */
function digestOf(record: CardRecord): string {
  const content = JSON.stringify(record);
  let digest = FNV_OFFSET;
  for (let at = 0; at < content.length; at += 1)
    digest = Math.imul(digest ^ content.charCodeAt(at), FNV_PRIME);
  return `${content.length.toString(16)}${(digest >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * The number stored with what the card under `key` holds. A version of the app that knows no numbers
 * changes the content alone, which is another message then: it has no number.
 */
export function storedNumber(drafts: Drafts, key: string): CardNumber | null {
  const [, messageId, drawnAt, digest] = NUMBER.exec(drafts.read(numberPlace(key))) ?? [];
  if (messageId === undefined) return null;
  const record = cardRecord(drafts, key);
  return record === null || digest !== digestOf(record)
    ? null
    : { messageId, drawnAtMs: Number(drawnAt) };
}

/** Stores `number` with what the card holds now; null forgets it, and so does an empty card. */
export function storeNumber(drafts: Drafts, key: string, number: CardNumber | null): void {
  const record = number === null ? null : cardRecord(drafts, key);
  const stored =
    number === null || record === null
      ? ""
      : `${number.messageId} ${number.drawnAtMs} ${digestOf(record)}`;
  if (stored !== drafts.read(numberPlace(key))) drafts.write(numberPlace(key), stored);
}

export const drawNumber = (drawnAtMs: number): CardNumber => ({
  messageId: newMessageNumber(),
  drawnAtMs,
});
