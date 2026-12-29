import type { ReactNode } from "react";

import { useItemSpace } from "../motion";

/**
 * One thumbnail or chip in the tray: one added while the person watches opens its width as it
 * fades in, and one removed fades out and closes its width where it was, so its neighbours slide
 * instead of jumping (ADE motion, "Coming and going" and "Space").
 */
export function TrayItem(props: {
  className: string | undefined;
  arrived: boolean;
  leaving: boolean;
  sweeping?: boolean;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLLIElement>(props.arrived, props.leaving, "inline");
  return (
    <li
      ref={space}
      className={props.className}
      data-preparing={props.sweeping === true ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </li>
  );
}
