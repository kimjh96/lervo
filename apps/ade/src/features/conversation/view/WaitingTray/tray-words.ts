import type { IntlShape, MessageDescriptor } from "react-intl";
import type { TrayFile, TrayImage } from "@lervo/ui";

import type { AttachedFile } from "../../../../ports";
import type { Waiting } from "../../model/attachments";
import { fileSize, type SizeUnit } from "../../model/file-size";
import { baseName, extension, folderName } from "../../model/files";

/** What waits in a card as its tray shows it: images as their previews, then files as chips. */
export function trayOf(
  intl: IntlShape,
  waiting: Waiting,
): { images: TrayImage[]; files: TrayFile[] } {
  return {
    images: waiting.images.map((item, index) => ({
      key: `image-${item.id}`,
      src: item.preview,
      preparing: item.image === undefined,
      removeLabel: intl.formatMessage({ id: "conversation.images.remove" }, { number: index + 1 }),
      alt:
        item.image === undefined
          ? intl.formatMessage({ id: "conversation.images.preparing" }, { number: index + 1 })
          : intl.formatMessage(
              { id: "conversation.images.attached" },
              { number: index + 1, width: item.image.width, height: item.image.height },
            ),
    })),
    files: waiting.files.map(({ id, file }) => trayFile(intl, `file-${id}`, file)),
  };
}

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
function trayFile(intl: IntlShape, key: string, file: AttachedFile): TrayFile {
  const folder = folderName(file.path);
  const kind = file.directory
    ? intl.formatMessage({ id: "conversation.files.folder" })
    : file.size === null
      ? "none"
      : sizeText(intl, fileSize(file.size));
  return {
    key,
    name: file.name,
    badge: extension(file.name).slice(0, 4).toUpperCase(),
    folder: file.directory,
    detail: intl.formatMessage({ id: "conversation.files.detail" }, { folder, kind }),
    removeLabel: intl.formatMessage(
      { id: "conversation.files.remove" },
      { name: baseName(file.path) },
    ),
  };
}
