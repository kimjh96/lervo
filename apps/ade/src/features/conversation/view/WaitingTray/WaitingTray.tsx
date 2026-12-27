import { useIntl } from "react-intl";
import { AttachmentTray } from "@lervo/ui";

import { useFiles } from "../../../../ports";
import type { Waiting } from "../../model/attachments";
import { useOpenImages } from "../ConversationImages";
import { trayOf } from "./tray-words";

/**
 * What waits in an input card, above its field: an image opens at full size, and a file shows in
 * Finder (Lervo ADE sessions, "Images in a message" and "Files in a message").
 */
export function WaitingTray(props: { waiting: Waiting; onRemove: (key: string) => void }) {
  const intl = useIntl();
  const open = useOpenImages();
  const files = useFiles();
  const { waiting } = props;
  const tray = trayOf(intl, waiting);
  return (
    <AttachmentTray
      images={tray.images}
      files={tray.files}
      onRemove={props.onRemove}
      onOpenImage={(index) => open(tray.images, index)}
      onOpenFile={(key) => {
        const path = waiting.files.find((item) => `file-${item.id}` === key)?.file.path;
        if (path !== undefined) files.reveal(path);
      }}
    />
  );
}
