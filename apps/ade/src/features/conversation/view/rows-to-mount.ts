import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";

/**
 * The rows to mount: those around the view, and every row above them from the first one not measured
 * yet. The rows of an earlier page are so measured in the frame the page lands in, and the
 * virtualizer moves the reader's place once, by the page's true height. Measured one by one as the
 * reader came to them, each row shorter than its estimate left a correction that WebKit cannot take
 * while the wheel runs; the virtualizer wrote their sum at the top, and pulled the rows back
 * (pli_68ce27a5). They unmount in the same frame, so none of them paints.
 *
 * The mounted rows lie in one flow, so the rows between are mounted with them.
 */
export function withUnmeasuredAbove(
  range: Range,
  isMeasured: (index: number) => boolean,
): number[] {
  const around = defaultRangeExtractor(range);
  const top = around[0] ?? 0;
  let first = 0;
  while (first < top && isMeasured(first)) first += 1;
  return [...Array.from({ length: top - first }, (_, at) => first + at), ...around];
}
