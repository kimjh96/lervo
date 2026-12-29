import type { ReactNode } from "react";
import { useItemSpace } from "@lervo/ui";

/** A project's row in the open list, which opens and closes its space as it comes and goes. */
export function ProjectRow(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  const space = useItemSpace<HTMLLIElement>(props.arrived, props.leaving);
  return (
    <li ref={space} aria-hidden={props.leaving ? true : undefined} inert={props.leaving}>
      {props.children}
    </li>
  );
}
