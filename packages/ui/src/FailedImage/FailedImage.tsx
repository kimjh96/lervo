import { sizes } from "@lervo/design-tokens";
import type { ReactNode } from "react";

import { TextButton } from "../TextButton";
import styles from "./FailedImage.module.css";

/**
 * Stands where an image that failed to show would be: the failure's code, then what happened in
 * words, and what the person can do about it, if anything. It takes the image's place and is never
 * narrower than an image tile, so its words fit where the image was tiny.
 */
export function FailedImage(props: {
  /** The image's own text, which names the place for screen readers. */
  alt: string;
  code: string;
  /** The system's own reason, as a code. */
  reason?: string | undefined;
  /** What happened, in words. */
  children: ReactNode;
  /** What can be done about it, such as reading the image again. */
  action?: { readonly label: ReactNode; readonly onClick: () => void } | undefined;
  /** The size the image would show at, in pixels. */
  width: number;
  height: number;
}) {
  return (
    <div
      className={styles.failed}
      style={{ width: Math.max(props.width, sizes.image.tile), minHeight: props.height }}
      role="group"
      aria-label={props.alt}
    >
      <code className={styles.code}>{props.code}</code>
      {/* motion: Fixed parts */}
      {props.reason === undefined ? null : <code className={styles.code}>{props.reason}</code>}
      <p className={styles.sentence}>{props.children}</p>
      {/* motion: Fixed parts */}
      {props.action === undefined ? null : (
        <span>
          <TextButton tone="link" onClick={props.action.onClick}>
            {props.action.label}
          </TextButton>
        </span>
      )}
    </div>
  );
}
