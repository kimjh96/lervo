import type { ImageMark } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";
import { ImageButton } from "@lervo/ui";

import type { ShownImage } from "../ConversationImagesProvider/ConversationImagesProvider";
import styles from "./MessageImageContent.module.css";
import { UnshownImage } from "../UnshownImage/UnshownImage";

export interface MessageImageProps {
  mark: ImageMark;
  lane: string;
  size: { width: number; height: number };
  alt: string;
  onOpen: () => void;
}

/** What an image's place shows: the image, why it failed to show, or a quiet tile. */
export function MessageImageContent(
  props: MessageImageProps & { shown: ShownImage; fadeIn: boolean },
) {
  const { shown } = props;
  if (shown.kind === "failed")
    return (
      <UnshownImage
        alt={props.alt}
        failure={shown.failure}
        size={props.size}
        onReadAgain={shown.readAgain}
      />
    );
  if (shown.kind === "missing")
    return (
      <span className={styles.ghost} style={props.size} role="img" aria-label={props.alt}>
        <FormattedMessage
          id="conversation.images.missing"
          values={{
            sized: props.mark.width === undefined || props.mark.height === undefined ? "no" : "yes",
            width: props.mark.width,
            height: props.mark.height,
          }}
        />
      </span>
    );
  return (
    // The button holds the image's place, so only the image fades in (ADE motion, "A message
    // arrives live").
    <ImageButton
      src={shown.kind === "read" ? shown.url : undefined}
      alt={props.alt}
      fadeIn={props.fadeIn}
      width={props.size.width}
      height={props.size.height}
      onClick={props.onOpen}
    />
  );
}
