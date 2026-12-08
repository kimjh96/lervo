import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useDeparting } from "../motion";
import { useFocusReturn } from "../focus";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from "../icons";
import styles from "./ImageViewer.module.css";
import { markLeaving, restartLeaving, turnAround } from "../motion";
import { OverlayBackdrop, overlayStyles } from "../Overlay";
import { Presence } from "../Presence";

export interface ViewedImage {
  readonly src: string;
  readonly alt: string;
}

/**
 * An image at full size over the blurred window, with only a close button and, for several
 * images, their count and arrows (Lervo ADE sessions, "Images in a message"). Escape or a click
 * outside the image closes it, and the arrow keys move between images. It takes the focus when it
 * opens and gives it back when it closes. It renders into the document's body, opens and closes by
 * the one overlay motion (`Overlay`, ADE motion, "Overlays"), and calls `onClose` once its closing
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
            <Arrow
              side="previous"
              label={props.labels.previous}
              shown={index > 0}
              onGo={() => onIndex(index - 1)}
            />
            <Arrow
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

/**
 * An arrow to the previous or next image. At the first or last image it fades out in its held
 * place, and back in when there is one to go to (ADE motion, "Coming and going").
 */
function Arrow(props: {
  side: "previous" | "next";
  label: string;
  shown: boolean;
  onGo: () => void;
}) {
  const icon: ReactNode =
    props.side === "previous" ? <ChevronLeftIcon size="lg" /> : <ChevronRightIcon size="lg" />;
  return (
    <Presence
      held
      dwell={false}
      enterOnMount={false}
      as="span"
      className={`${styles.arrowPlace} ${styles[props.side]}`}
    >
      {props.shown ? (
        <button
          type="button"
          className={styles.arrow}
          aria-label={props.label}
          onClick={props.onGo}
        >
          {icon}
        </button>
      ) : null}
    </Presence>
  );
}

/**
 * One image on the viewer's stage. Whether it arrived while another left is kept from its first
 * render, so its fade keeps its start when the old image is gone.
 */
function ShownImage(props: { image: ViewedImage; leaving: boolean; crossing: boolean }) {
  const [crossing, setCrossing] = useState(props.crossing);
  // An image that left crosses when it comes back: only the overlay's opening rises.
  if (props.leaving && !crossing) setCrossing(true);
  const image = useRef<HTMLImageElement>(null);
  // The leaving mark starts from the opacity on screen, so an image cut off as it arrived never
  // flashes whole; an image moved back to while it leaves turns around from where it is, on the
  // clock the images that now leave restart on (ADE motion, rule 3).
  useLayoutEffect(() => {
    const element = image.current;
    if (element === null) return;
    if (props.leaving) markLeaving(element);
    else if (element.hasAttribute("data-leaving")) turnAround(element);
  }, [props.leaving]);
  return (
    <img
      ref={image}
      className={`${styles.image} ${overlayStyles.picture}`}
      data-crossing={crossing ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
      src={props.image.src}
      alt={props.leaving ? "" : props.image.alt}
    />
  );
}
