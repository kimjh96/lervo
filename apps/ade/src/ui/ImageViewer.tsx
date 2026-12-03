import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useFocusReturn } from "./focus-return";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from "./icons";
import styles from "./ImageViewer.module.css";
import { Presence } from "./Presence";

/** Longer than the closing motion: a window that runs no animation closes after it. */
const CLOSE_FALLBACK_MS = 400;

export interface ViewedImage {
  readonly src: string;
  readonly alt: string;
}

/**
 * An image at full size over the blurred window, with only a close button and, for several
 * images, their count and arrows (Lervo ADE sessions, "Images in a message"). Escape or a click
 * outside the image closes it, and the arrow keys move between images. It takes the focus when it
 * opens and gives it back when it closes. It renders into the document's body and plays its own
 * closing, the blur easing out, and calls `onClose` once that ends.
 */
export function ImageViewer(props: {
  images: readonly ViewedImage[];
  index: number;
  labels: { dialog: string; close: string; previous: string; next: string; count: string };
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const { images, index, onIndex, onClose } = props;
  const image = images[index];
  const [closing, setClosing] = useState(false);
  const requestClose = () => {
    // Without motion, or once already closing, it closes at once.
    if (closing || window.matchMedia("(prefers-reduced-motion: reduce)").matches) onClose();
    else setClosing(true);
  };
  // A window that runs no animation, such as a hidden one, still closes.
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(onClose, CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);
  const viewer = useRef<HTMLDivElement>(null);
  useFocusReturn(viewer);
  useEffect(() => {
    close.current?.focus();
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestClose();
      else if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (event.key === "ArrowRight" && index < images.length - 1) onIndex(index + 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (image === undefined) return null;
  const several = images.length > 1;
  return createPortal(
    <div
      ref={viewer}
      className={styles.viewer}
      role="dialog"
      aria-modal="true"
      aria-label={props.labels.dialog}
      data-closing={closing ? "" : undefined}
    >
      <div className={styles.blur} />
      {/* A click on the blurred window outside the image closes it, as Escape does. */}
      <button
        type="button"
        className={styles.veil}
        tabIndex={-1}
        aria-hidden="true"
        onClick={requestClose}
        onAnimationEnd={(event) => {
          if (closing && event.target === event.currentTarget) onClose();
        }}
      />
      {/* Each image arrives with its own fade, so moving between images never swaps one in a
          frame. */}
      <img key={image.src} className={styles.image} src={image.src} alt={image.alt} />
      <button
        ref={close}
        type="button"
        className={styles.close}
        aria-label={props.labels.close}
        onClick={requestClose}
      >
        <CloseIcon size="md" />
      </button>
      {/* motion: Coming and going */}
      {several ? (
        <>
          <button
            type="button"
            className={styles.arrow}
            data-side="previous"
            aria-label={props.labels.previous}
            disabled={index === 0}
            onClick={() => onIndex(index - 1)}
          >
            <ChevronLeftIcon size="lg" />
          </button>
          <button
            type="button"
            className={styles.arrow}
            data-side="next"
            aria-label={props.labels.next}
            disabled={index === images.length - 1}
            onClick={() => onIndex(index + 1)}
          >
            <ChevronRightIcon size="lg" />
          </button>
          <p className={styles.count}>
            <Presence as="span" contentKey={props.labels.count}>
              {props.labels.count}
            </Presence>
          </p>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
