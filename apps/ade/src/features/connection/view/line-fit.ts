import { type RefObject, useLayoutEffect, useState } from "react";

/** The parts of a footer line the fit is measured from. */
export interface LineParts {
  /** The line, whose content width is the room. */
  readonly line: RefObject<HTMLElement | null>;
  /** The status dot before the sentence. */
  readonly dot: RefObject<HTMLElement | null>;
  /** The whole sentence on one row, laid out off the flow and hidden. */
  readonly sentence: RefObject<HTMLElement | null>;
  /** "+N" and the action or caret, together. */
  readonly tail: RefObject<HTMLElement | null>;
}

const px = (value: string) => Number.parseFloat(value) || 0;

/** The widths a line's fit is decided from, in CSS pixels. */
export interface LineWidths {
  /** The line's content width. */
  readonly room: number;
  readonly dot: number;
  /** The gap between the dot and the sentence. */
  readonly headGap: number;
  /** The whole sentence on one row. */
  readonly sentence: number;
  /** The gap between the sentence and "+N" with the action. */
  readonly lineGap: number;
  /** "+N" and the action or caret, together. */
  readonly tail: number;
}

/**
 * Whether the sentence does not fit on one row beside its dot, "+N", and action. A sentence that
 * fits to within half a pixel stays on one row, so rounding never wraps it.
 */
export function lineWraps(widths: LineWidths): boolean {
  const needed = widths.dot + widths.headGap + widths.sentence + widths.lineGap + widths.tail;
  return needed > widths.room + 0.5;
}

/**
 * Whether the line's sentence does not fit on one row beside its dot, "+N", and action, so "+N"
 * and the action move to a second row (Mira, 2026-12-01). It is measured, never chosen by the
 * notice's kind, so any sentence at any sidebar width wraps instead of ending in an ellipsis. It
 * measures again when the line, the sentence, or the tail changes size, such as when "+N" arrives
 * or the window narrows. The tail keeps its width on either row, so the answer never flips back
 * and forth.
 */
export function useLineWraps(parts: LineParts): boolean {
  const [wraps, setWraps] = useState(false);
  const { line, dot, sentence, tail } = parts;
  useLayoutEffect(() => {
    const [box, mark, words, rest] = [line.current, dot.current, sentence.current, tail.current];
    if (box === null || mark === null || words === null || rest === null) return;
    const measure = () => {
      const style = getComputedStyle(box);
      const head = mark.parentElement;
      setWraps(
        lineWraps({
          room: box.clientWidth - px(style.paddingInlineStart) - px(style.paddingInlineEnd),
          dot: mark.getBoundingClientRect().width,
          headGap: head === null ? 0 : px(getComputedStyle(head).columnGap),
          sentence: words.getBoundingClientRect().width,
          lineGap: px(style.columnGap),
          tail: rest.getBoundingClientRect().width,
        }),
      );
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    for (const element of [box, words, rest]) observer.observe(element);
    return () => observer.disconnect();
  }, [line, dot, sentence, tail]);
  return wraps;
}
