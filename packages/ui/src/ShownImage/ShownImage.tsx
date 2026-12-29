import { useLayoutEffect, useRef, useState } from "react";

import styles from "./ShownImage.module.css";
import { markLeaving, turnAround } from "../motion";
import { overlayStyles } from "../overlay-motion";

export interface ViewedImage {
  readonly src: string;
  readonly alt: string;
}

/**
 * One image on the viewer's stage. Whether it arrived while another left is kept from its first
 * render, so its fade keeps its start when the old image is gone.
 */
export function ShownImage(props: { image: ViewedImage; leaving: boolean; crossing: boolean }) {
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
