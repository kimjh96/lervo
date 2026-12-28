// What the line under an input card can say about what waits in it (Lervo ADE sessions, "Images in a
// message", "Files in a message" and "Room for drafts").
import type { Drafts, ImageFailure } from "../../../ports";
import { filesRecord } from "./kept-files";
import { imagesRecord } from "./kept-images";

/** Why something pasted or dropped was not added, as the line under the card says. */
export type AttachmentNotice =
  | "unsupported"
  | "tooMany"
  | ImageFailure["code"]
  | "tooManyFiles"
  | DraftImagesCode
  | DraftFilesCode
  | "draft_unkept";

/** Whether anything the card holds under `key` could not be stored: its words, or either record. */
export const draftUnkept = (drafts: Drafts, key: string): boolean =>
  [key, imagesRecord(key), filesRecord(key)].some(drafts.unkept);

/**
 * What went wrong with the images kept for a card: fewer came back than waited there, those kept
 * could not be read, or those in it now could not be stored.
 */
export type DraftImagesCode =
  "draft_images_lost" | "draft_images_unreadable" | "draft_images_unkept";

/**
 * What went wrong with the files kept for a card: some are no longer where they were, or the Mac
 * could not say whether they are.
 */
export type DraftFilesCode = "draft_files_gone" | "draft_files_unchecked";
