import { type RefObject, useLayoutEffect, useRef } from "react";

import { useResizeSpace } from "../motion";

/** The height of the field's text, up to `maxLines` of it. */
function heightOfText(field: HTMLTextAreaElement, maxLines: number): number {
  const style = getComputedStyle(field);
  const lineHeight = Number.parseFloat(style.lineHeight);
  // The field's height is its text's: the scroll height less its padding, which holds the card's
  // padding that moved inside it (`--field-bleed-*`) and the field's own space around its lines.
  // Counting that padding as text made a one-line field a further 12 px tall.
  const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  const natural = field.scrollHeight - (Number.isNaN(padding) ? 0 : padding);
  return Math.min(natural, Number.isNaN(lineHeight) ? natural : lineHeight * maxLines);
}

/**
 * Sizes a card's field to its text, up to `maxLines`, inside the box that takes its space in the
 * card, and returns the refs of both. The box opens and closes the space of lines that come and go
 * (ADE motion, "Space"). Given back in one frame, the lines of a sent message dropped the
 * conversation above by all of them, and the message then pushed it up again as it opened its own
 * space (pli_eaaed1b7).
 *
 * The box moves, not the field: the field has its new height at once and stands at the box's bottom
 * (`.words`), so the line being written shows whole from the first frame.
 */
export function useFieldHeight({
  value,
  rows,
  maxLines,
}: {
  value: string;
  rows: number;
  maxLines: number | undefined;
}): {
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  boxRef: RefObject<HTMLSpanElement | null>;
} {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (field === null || maxLines === undefined) return;
    field.style.height = "auto";
    field.style.height = `${heightOfText(field, maxLines)}px`;
  }, [value, rows, maxLines]);
  // After the field took its new height, so the box moves to it in the same commit.
  const boxRef = useResizeSpace<HTMLSpanElement>();
  return { fieldRef, boxRef };
}
