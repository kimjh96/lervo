import { type HTMLAttributes, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useItemFade, useItemSpace } from "@lervo/ui";

/**
 * A row of the conversation, which its virtual list places and measures (ADE motion, "A message
 * arrives live"). A row that arrives while the person watches opens its space as it fades in, as a
 * row of any other list does. At the live end the list follows it as it follows a reply that grows;
 * away from it, the rows under it go down with that space. One that lands above the view takes its
 * space at once and fades in, and the row being read stays.
 */
export function ArrivingRow({
  arrived,
  opens,
  measure,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  arrived: boolean;
  /** Whether a row that arrives opens its space; read as the row mounts. */
  opens: boolean;
  /** The virtual list's measuring ref, told whether the row arrives as it mounts. */
  measure: (node: HTMLDivElement | null, arrived: boolean) => void;
}) {
  const [arrives] = useState(arrived);
  const [opening] = useState(arrived && opens);
  const row = useRef<HTMLDivElement>(null);
  const spaceRef = useItemSpace<HTMLDivElement>(opening, false);
  const fadeRef = useItemFade<HTMLDivElement>(arrived && !opening);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      row.current = spaceRef.current = fadeRef.current = node;
    },
    [spaceRef, fadeRef],
  );
  // After the space started to open, so the list never takes the row's whole height first. Measured
  // as the row was attached, it went that far down and came back in the same frame.
  useLayoutEffect(() => {
    measure(row.current, arrives);
    return () => measure(null, false);
  }, [measure, arrives]);
  return <div ref={ref} {...props} />;
}
