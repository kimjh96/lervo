import { useLayoutEffect, useRef, useState } from "react";

import styles from "./MiddleTruncate.module.css";

/** A path's folders and its last part with the slash before it, so the folders give way first. */
export function pathParts(path: string): { head: string; tail: string } {
  const cut = path.replace(/\/+$/u, "").lastIndexOf("/");
  // The slash goes with the last part, so a cut folder still reads as a folder: `app…/File.css`.
  return cut < 0 ? { head: "", tail: path } : { head: path.slice(0, cut), tail: path.slice(cut) };
}

/** The longest start of `text` that, with an ellipsis, fits `width` as `measure` measures it. */
export function fittedStart(
  text: string,
  width: number,
  measure: (text: string) => number,
): string {
  if (measure(text) <= width) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${text.slice(0, middle)}…`) <= width) low = middle;
    else high = middle - 1;
  }
  return `${text.slice(0, low)}…`;
}

/**
 * A path or identifier that truncates in the middle (ADE design system, "Truncation"): its folders
 * shorten first, and its last part, the file's own name, stays whole until no folder is left to
 * give way, so the end that tells files apart is never the end that is cut. The whole path is its
 * tooltip. It sets no face; the place it sits in does.
 *
 * The folders' place takes its width from their whole text, which it holds unseen, so the layout
 * never depends on what it shows. What it shows is cut to whole characters and an ellipsis and
 * ends at the place's end, so the ellipsis meets the slash with no blank between them; an
 * ellipsis the browser draws leaves the unused part of a cut character blank (Mira, 2026-12-04).
 */
export function MiddleTruncate(props: { text: string; className?: string | undefined }) {
  const { head, tail } = pathParts(props.text);
  const place = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(head);
  useLayoutEffect(() => {
    const element = place.current;
    if (element === null || head === "") return;
    const context = document.createElement("canvas").getContext("2d");
    if (context === null) return;
    const fit = () => {
      context.font = getComputedStyle(element).font;
      setShown(fittedStart(head, element.clientWidth, (text) => context.measureText(text).width));
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const sizes = new ResizeObserver(fit);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [head]);
  return (
    <span
      className={props.className === undefined ? styles.path : `${styles.path} ${props.className}`}
      title={props.text}
    >
      {/* motion: Fixed parts */}
      {head === "" ? null : (
        <span ref={place} className={styles.head}>
          <span className={styles.sizer} aria-hidden="true">
            {head}
          </span>
          <span className={styles.shown}>{shown}</span>
        </span>
      )}
      <span className={styles.tail}>{tail}</span>
    </span>
  );
}
