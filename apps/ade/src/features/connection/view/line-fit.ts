import { type RefObject, useLayoutEffect, useState } from "react";

/** The parts of a footer line the fit is measured from. */
export interface LineParts {
  /** The line, whose content width is the room. */
  readonly line: RefObject<HTMLElement | null>;
  /** The status dot before the sentence. */
  readonly dot: RefObject<HTMLElement | null>;
  /** The whole sentence on one row, laid out off the flow and hidden. */
  readonly sentence: RefObject<HTMLElement | null>;
  /** "+N" after the sentence's last word, with its gap; nothing without one. */
  readonly more: RefObject<HTMLElement | null>;
  /** The action, or the caret on a line without one. */
  readonly control: RefObject<HTMLElement | null>;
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
  /** "+N" with its gap after the sentence; 0 without one. */
  readonly more: number;
  /** The gap between the sentence and the action. */
  readonly lineGap: number;
  /** The action, or the caret; 0 without either. */
  readonly control: number;
}

/**
 * Whether the action must move to a second row because the sentence and "+N" do not fit beside it
 * on one row. A line that fits to within half a pixel stays on one row, so rounding never wraps it.
 */
export function lineWraps(widths: LineWidths): boolean {
  if (widths.control === 0) return false;
  const needed =
    widths.dot + widths.headGap + widths.sentence + widths.more + widths.lineGap + widths.control;
  return needed > widths.room + 0.5;
}

/**
 * Whether the line's action moves to a second row (Mira, 2026-12-01): only when the sentence and
 * "+N" do not fit beside it. "+N" stays after the sentence's last word on the first row, where a
 * sentence too long for the narrowest sidebar wraps. It is measured, never chosen by the notice's
 * kind, so no sentence ends in an ellipsis at any width. It measures again when the line, the
 * sentence, "+N", or the action changes size, such as when "+N" arrives or the window narrows.
 * The measured widths do not depend on the answer, so it never flips back and forth.
 */
export function useLineWraps(parts: LineParts): boolean {
  const [wraps, setWraps] = useState(false);
  const { line, dot, sentence, more, control } = parts;
  useLayoutEffect(() => {
    const [box, mark, words, count] = [line.current, dot.current, sentence.current, more.current];
    if (box === null || mark === null || words === null || count === null) return;
    const width = (element: Element | null) =>
      element === null ? 0 : element.getBoundingClientRect().width;
    const measure = () => {
      const style = getComputedStyle(box);
      const head = mark.parentElement;
      setWraps(
        lineWraps({
          room: box.clientWidth - px(style.paddingInlineStart) - px(style.paddingInlineEnd),
          dot: width(mark),
          headGap: head === null ? 0 : px(getComputedStyle(head).columnGap),
          sentence: width(words),
          more: width(count),
          lineGap: px(style.columnGap),
          control: width(control.current),
        }),
      );
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    for (const element of [box, words, count, control.current])
      if (element !== null) observer.observe(element);
    return () => observer.disconnect();
  }, [line, dot, sentence, more, control]);
  return wraps;
}
