// What a card needs only once something is added to it: the part that adds, the words of the files
// it adds, and why something was not added or kept. It is a chunk of its own with its own messages (`parts.ts`).
import { MAX_SENT_IMAGES } from "@lervo/session-host-contract";
import type { IntlShape, MessageDescriptor } from "react-intl";
import type { TrayFile } from "@lervo/ui";

import type { AttachedFile } from "../../../ports";
import type { AttachmentNotice } from "../model/attachments";
import { type SizeUnit, fileSize } from "../model/file-kinds";
import { baseName, fileBadge, folderName, MAX_ATTACHED_FILES } from "../model/files";

export { Adding } from "../model/adding";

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
} as const satisfies Record<AttachmentNotice, MessageDescriptor>;

/** A notice's words with what they format with: the limits, and the code some of them name. */
export const noticeWords = (code: AttachmentNotice) => ({
  ...notices[code],
  values: { count: MAX_SENT_IMAGES, files: MAX_ATTACHED_FILES, code },
});

/** What the line under a card says of its attachments. */
export type NoticeWords = ReturnType<typeof noticeWords>;

/** Each size unit's words. */
const SIZE_UNITS: Readonly<Record<SizeUnit, MessageDescriptor>> = {
  B: { id: "conversation.files.size.B" },
  KB: { id: "conversation.files.size.KB" },
  MB: { id: "conversation.files.size.MB" },
  GB: { id: "conversation.files.size.GB" },
  TB: { id: "conversation.files.size.TB" },
};

/** A size in the locale's numbers, such as "84 KB" or "1.2 MB". */
function sizeText(intl: IntlShape, size: ReturnType<typeof fileSize>): string {
  const value = intl.formatNumber(size.value, { maximumFractionDigits: size.decimals });
  return intl.formatMessage(SIZE_UNITS[size.unit], { value });
}

/** A waiting file as its chip shows it: the folder it is in, and its size or that it is a folder. */
export function trayFile(intl: IntlShape, key: string, file: AttachedFile): TrayFile {
  const folder = folderName(file.path);
  const kind = file.directory
    ? intl.formatMessage({ id: "conversation.files.folder" })
    : file.size === null
      ? "none"
      : sizeText(intl, fileSize(file.size));
  return {
    key,
    name: file.name,
    badge: fileBadge(file.name),
    folder: file.directory,
    detail: intl.formatMessage({ id: "conversation.files.detail" }, { folder, kind }),
    removeLabel: intl.formatMessage(
      { id: "conversation.files.remove" },
      { name: baseName(file.path) },
    ),
  };
}
