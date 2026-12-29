import type { ReactNode } from "react";

import { scrollSidesClass, useScrollSides } from "../scroll";
import styles from "./WideBlock.module.css";

/**
 * A block whose lines may run past its side, such as code, a tool's output, or a table: it scrolls
 * sideways, its words fade at a side that hides more, and it joins the focus order while it hides
 * any (ADE motion, "Scroll edges"). `code` holds preformatted text, `filled` lays it on the code
 * surface. `className` places the block; `wordsClassName` gives the words their type and their
 * space to the block's sides, which scrolls with them.
 */
export function WideBlock(props: {
  children: ReactNode;
  code?: { readonly language: string | undefined };
  filled?: boolean;
  className?: string | undefined;
  wordsClassName?: string | undefined;
}) {
  const scrolls = useScrollSides<HTMLDivElement & HTMLPreElement>();
  const Words = props.code === undefined ? "div" : "pre";
  return (
    <div
      className={[styles.box, props.className].filter(Boolean).join(" ")}
      data-filled={props.filled === true ? "" : undefined}
    >
      <Words
        ref={scrolls}
        className={[styles.scroll, scrollSidesClass, props.wordsClassName]
          .filter(Boolean)
          .join(" ")}
        data-language={props.code?.language}
      >
        {props.children}
      </Words>
    </div>
  );
}
