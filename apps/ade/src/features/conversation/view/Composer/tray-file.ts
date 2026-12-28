// A file waiting in a card as its chip says it. A kept file is in the card's first frame, so this
// loads with the card and not with the part that adds.
import type { IntlShape } from "react-intl";
import type { TrayFile } from "@lervo/ui";

import type { AttachedFile } from "../../../../ports";
import { baseName, fileBadge, fileSize, folderName } from "../../model/files";

/** A size in the locale's numbers, such as "84 KB" or "1.2 MB". */
function sizeText(intl: IntlShape, size: ReturnType<typeof fileSize>): string {
  const value = intl.formatNumber(size.value, { maximumFractionDigits: size.decimals });
  return intl.formatMessage({ id: "conversation.files.size" }, { value, unit: size.unit });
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
