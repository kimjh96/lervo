import { type HTMLAttributes, useCallback } from "react";
import { useItemFade } from "@lervo/ui";

/**
 * A row of the conversation, which its virtual list places and measures. A row that arrives while
 * the person watches fades in and rises through the shared item fade, and earlier rows stay still
 * (ADE motion, "A message arrives live").
 */
export function ArrivingRow({
  arrived,
  measure,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  arrived: boolean;
  /** The virtual list's measuring ref. */
  measure: (node: HTMLDivElement | null) => void;
}) {
  const fadeRef = useItemFade<HTMLDivElement>(arrived);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      fadeRef.current = node;
      measure(node);
    },
    [fadeRef, measure],
  );
  return <div ref={ref} {...props} />;
}
