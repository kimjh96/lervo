// The demo of a wide block (ADE motion, "Scroll edges"): one that fits is sharp; one that does not
// fades at its right side, between its ends at both, and at its end at the left alone.
import { WideBlock } from "@lervo/ui";
import { useEffect, useRef } from "react";

import styles from "./WideBlockDemo.module.css";

/** Lines of code in a place narrower than the long ones, scrolled to `at`. */
export function WideBlockDemo(props: {
  lines: readonly string[];
  at?: "middle" | "end" | undefined;
}) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const words = place.current?.querySelector("pre");
    if (props.at === undefined || words === null || words === undefined) return;
    const hidden = words.scrollWidth - words.clientWidth;
    words.scrollLeft = props.at === "end" ? hidden : hidden / 2;
  }, [props.at]);
  return (
    <div ref={place} className={styles.place}>
      <WideBlock filled code={{ language: undefined }} wordsClassName={styles.code}>
        <code>{props.lines.join("\n")}</code>
      </WideBlock>
    </div>
  );
}
