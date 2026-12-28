import { useLayoutEffect, useRef, useState } from "react";

import { heldStage, type LineFit, nextFit } from "../../model/line-fit";

/**
 * The form of the status line's sentence that fits its room, and whether it was measured for these
 * words. It measures at once when the words change, before the frame paints, and again as the
 * room's or the laid-out forms' width changes. Each laid-out form holds the whole sentence, every
 * clause with its separator, so its width compares with the room's. Until the first measurement it
 * knows no form, and the line paints none, so its first paint holds the form that fits instead of
 * the fullest one that then changes (ADE motion, rule 5).
 */
export function useFittedStage(key: string, stages: number) {
  const row = useRef<HTMLDivElement>(null);
  const measured = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<LineFit>({ key: "", stages: 0, index: 0 });
  useLayoutEffect(() => {
    const line = row.current;
    const shapes = measured.current;
    if (line === null || shapes === null) return;
    const measure = () => {
      const widths = [...shapes.children].map((each) => each.getBoundingClientRect().width);
      const room = line.clientWidth;
      setFit((last) => nextFit(last, key, widths, room));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    observer.observe(shapes);
    return () => observer.disconnect();
  }, [key]);
  // Whether any words were measured yet: before that, the line knows no stage to paint.
  const known = fit.key !== "";
  return [row, measured, heldStage(fit, stages), fit.key === key, known] as const;
}
