import { FormattedMessage } from "react-intl";
import { sizes } from "@lervo/design-tokens";

import { IMAGE_NOT_KEPT } from "../../model/images";
import styles from "./UnkeptImage.module.css";

/**
 * Stands in a bubble where an image the session host could not save would show: what happened, in
 * words, with its code and the system's reason (Lervo ADE sessions, "Kept images"). It takes the
 * image's place and is never smaller than a tile, so the words fit where the image was tiny.
 */
export function UnkeptImage(props: {
  /** The image's own name for screen readers, which the words follow. */
  alt: string;
  reason: string;
  size: { width: number; height: number };
}) {
  return (
    <div
      className={styles.unkept}
      style={{
        width: Math.max(props.size.width, sizes.image.tile),
        minHeight: props.size.height,
      }}
      role="group"
      aria-label={props.alt}
    >
      <p className={styles.sentence}>
        <FormattedMessage id="conversation.images.unkept" values={{ reason: props.reason }} />
      </p>
      <code className={styles.code}>{IMAGE_NOT_KEPT}</code>
      <code className={styles.code}>{props.reason}</code>
    </div>
  );
}
