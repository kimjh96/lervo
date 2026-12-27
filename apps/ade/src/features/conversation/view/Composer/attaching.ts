// What a card needs only once something is added to it: the part that adds, and why something was
// not added or kept. It is a chunk of its own with its own messages (`parts.ts`).
import { MAX_SENT_IMAGES } from "@lervo/session-host-contract";
import type { IntlShape, MessageDescriptor } from "react-intl";

import type { AttachmentNotice } from "../../model/attachment-notice";
import { isGone, type WaitingFile } from "../../model/attachments";
import { MAX_ATTACHED_FILES } from "../../model/files";

export { Adding } from "../../model/adding";

/** Each notice's words, as the line under the card says it. */
const notices = {
  unsupported: { id: "conversation.images.unsupported" },
  tooMany: { id: "conversation.images.tooMany" },
  image_unreadable: { id: "conversation.images.unreadable" },
  image_too_large: { id: "conversation.images.tooLarge" },
  image_drawing_unavailable: { id: "conversation.images.drawingUnavailable" },
  tooManyFiles: { id: "conversation.files.tooMany" },
  draft_images_lost: { id: "conversation.images.lost" },
  draft_images_unreadable: { id: "conversation.images.keptUnreadable" },
  draft_images_unkept: { id: "conversation.images.notSaved" },
  draft_files_gone: { id: "conversation.files.gone" },
  draft_unkept: { id: "conversation.draft.notSaved" },
  draft_files_unchecked: { id: "conversation.files.unchecked" },
} as const satisfies Record<AttachmentNotice, MessageDescriptor>;

/**
 * A notice's words with what they format with: the limits, the code, and the names of those of the
 * card's `files` that are gone.
 */
export function noticeWords(
  intl: IntlShape,
  code: AttachmentNotice,
  files: readonly WaitingFile[],
) {
  const gone = files.filter(isGone).map(({ file }) => file.name);
  const count = code === "draft_files_gone" ? gone.length : MAX_SENT_IMAGES;
  const names = intl.formatList(gone);
  return { ...notices[code], values: { count, files: MAX_ATTACHED_FILES, code, names } };
}

/** What the line under a card says of its attachments. */
export type NoticeWords = ReturnType<typeof noticeWords>;
