import type { ReactNode } from "react";
import { useItemSpace } from "@lervo/ui";

/**
 * A workspace row: one that arrives while the person watches opens its space and enters; one that
 * leaves fades and closes its space where it was (ADE motion, "Coming and going" and "Space").
 */
export function MovingRow(props: {
  arrived: boolean;
  /** Shown by an unfold of its parent: it opens its space and fades in, as folding in reverse. */
  revealed: boolean;
  leaving: boolean;
  /** 1 for a sub-conversation under its parent (ADR-0666). */
  depth: 0 | 1;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLLIElement>(props.arrived || props.revealed, props.leaving);
  return (
    <li
      ref={space}
      data-depth={props.depth === 1 ? "1" : undefined}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </li>
  );
}
