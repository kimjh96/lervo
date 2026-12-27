// What a card needs only once something is added to it: the part that adds, and the words of the
// files it adds. It is a chunk of its own with its own messages (`parts.ts`).
import type { IntlShape, MessageDescriptor } from "react-intl";
import type { TrayFile } from "@lervo/ui";

import type { AttachedFile } from "../../../ports";
import { type SizeUnit, extension, fileSize } from "../model/file-kinds";
import { baseName, folderName } from "../model/files";

export { Adding } from "../model/adding";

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
    badge: extension(file.name).slice(0, 4).toUpperCase(),
    folder: file.directory,
    detail: intl.formatMessage({ id: "conversation.files.detail" }, { folder, kind }),
    removeLabel: intl.formatMessage(
      { id: "conversation.files.remove" },
      { name: baseName(file.path) },
    ),
  };
}
