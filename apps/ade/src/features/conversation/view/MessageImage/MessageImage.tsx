import { useState } from "react";
import { Presence } from "@lervo/ui";

import { useShownImage } from "../ConversationImagesProvider/ConversationImagesProvider";
import styles from "./MessageImage.module.css";
import {
  type MessageImageProps,
  MessageImageContent,
} from "../MessageImageContent/MessageImageContent";

export function MessageImage(props: MessageImageProps) {
  const shown = useShownImage(props.mark.imageId, props.lane);
  // An image already read, as in loaded history, shows with its row; one read after its place
  // painted fades in (ADE motion, principle 8).
  const [readAtFirst] = useState(shown.kind === "read");
  // An image keeps its place as it is read; only a failure or a quiet tile takes it over, and a
  // failure may need more room than a small image (ADE motion, "Changing in place").
  const holds = shown.kind === "failed" || shown.kind === "missing" ? shown.kind : "image";
  return (
    <Presence className={styles.place} contentKey={holds} dwell={false} enterOnMount={false}>
      <MessageImageContent {...props} shown={shown} fadeIn={!readAtFirst} />
    </Presence>
  );
}
