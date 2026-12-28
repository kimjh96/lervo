import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useDeparting } from "../motion";
import { useFocusReturn } from "../focus";
import { CloseIcon } from "../icons";
import styles from "./ImageViewer.module.css";
import { restartLeaving } from "../motion";
import { OverlayBackdrop } from "../OverlayBackdrop";
import { overlayStyles } from "../overlay-motion";
import { Presence } from "../Presence";
import { type ViewedImage, ShownImage } from "../ShownImage";
import { ImageArrow } from "../ImageArrow";

/**
 * An image at full size over the blurred window, with only a close button and, for several
 * images, their count and arrows (Lervo ADE sessions, "Images in a message"). Escape or a click
 * outside the image closes it, and the arrow keys move between images. It takes the focus when it
 * opens and gives it back when it closes. It renders into the document's body, opens and closes by
 * the one overlay motion (`overlay-motion`, ADE motion, "Overlays"), and calls `onClose` once its closing
 * ends.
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
  // The image moved away from fades out where it was while the new one fades in.
  const departed = useDeparting(image === undefined ? [] : [image], srcOf);
  const [closing, setClosing] = useState(false);
  const requestClose = () => {
    // Asked again while it closes, it closes at once.
    if (closing) onClose();
    else setClosing(true);
  };
  const viewer = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useFocusReturn(viewer);
  // Each move starts every image that still leaves again, from the opacity on screen, so all of
  // them leave on the arriving image's clock and the stage shows one whole image in every frame
  // (ADE motion, rule 3). Moved twice within `enter`, the earlier image kept its own clock and the
  // stage showed 0.84 of an image (Bora, pli_1099e63c). It runs after each image's own effect,
  // which marks the image just moved away from.
  useLayoutEffect(() => {
    for (const leaving of stage.current?.querySelectorAll<HTMLElement>("[data-leaving]") ?? [])
      restartLeaving(leaving);
  }, [image?.src]);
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
      className={overlayStyles.layer}
      // A menu opened inside stacks over this layer (ADE design system, "Layers").
      data-dialog-layer=""
      role="dialog"
      aria-modal="true"
      aria-label={props.labels.dialog}
      data-closing={closing ? "" : undefined}
    >
      {/* A press on the blurred window outside the image closes it, as Escape does. */}
      <OverlayBackdrop veil="image" closing={closing} onOutside={requestClose} onClosed={onClose} />
      {/* Moving between images crosses them in place, on one clock over `enter` (ADE motion,
          rule 3). */}
      <div ref={stage} className={styles.stage}>
        {onStage(images, [...departed, image]).map((shown) => (
          <ShownImage
            key={shown.src}
            image={shown}
            leaving={shown !== image}
            crossing={shown === image && departed.length > 0}
          />
        ))}
      </div>
      <div className={`${styles.controls} ${overlayStyles.content}`}>
        <button
          ref={close}
          type="button"
          className={styles.close}
          aria-label={props.labels.close}
          onClick={requestClose}
        >
          <CloseIcon size="lg" />
        </button>
        {/* The images a viewer shows never change while it is open. */}
        {/* motion: Fixed parts */}
        {several ? (
          <>
            <ImageArrow
              side="previous"
              label={props.labels.previous}
              shown={index > 0}
              onGo={() => onIndex(index - 1)}
            />
            <ImageArrow
              side="next"
              label={props.labels.next}
              shown={index < images.length - 1}
              onGo={() => onIndex(index + 1)}
            />
            <p className={styles.count}>
              <Presence dwell={false} as="span" contentKey={props.labels.count}>
                {props.labels.count}
              </Presence>
            </p>
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

const srcOf = (image: ViewedImage): string => image.src;

/**
 * The images on the stage in the viewer's own order, so an image moved back to keeps its place in
 * the document: moved, it would start its animations over.
 */
const onStage = (images: readonly ViewedImage[], shown: readonly ViewedImage[]) =>
  images.filter((image) => shown.some((one) => one.src === image.src));
