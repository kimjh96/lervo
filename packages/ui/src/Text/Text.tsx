import type { ReactNode, Ref } from "react";

import styles from "./Text.module.css";

/**
 * Text a screen shows, in a type role and a text color, so a feature's stylesheet decides only
 * where it stands (ADE design system, "Screens compose; components style"). `tone` follows what
 * the reader does with the words: `primary` to act on, `secondary` to support that, `tertiary` for
 * what no decision needs, and `attention` for what waits on the person. Without a `type` or a
 * `tone` it takes its holder's, as words inside a line do. `className` only places it.
 */
export function Text({
  as: Tag = "span",
  type,
  tone,
  className,
  children,
  ref,
}: {
  as?: "span" | "p" | "div" | "h1";
  type?: "title" | "body" | "note" | "meta";
  tone?: "primary" | "secondary" | "tertiary" | "attention";
  className?: string | undefined;
  children: ReactNode;
  ref?: Ref<HTMLElement> | undefined;
}) {
  return (
    <Tag
      // Every element it takes is a plain `HTMLElement` to its holder, which only measures it.
      ref={ref as Ref<never>}
      className={[styles.text, className].filter(Boolean).join(" ")}
      data-type={type}
      data-tone={tone}
    >
      {children}
    </Tag>
  );
}
