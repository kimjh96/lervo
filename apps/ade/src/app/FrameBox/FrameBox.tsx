import type { ReactNode } from "react";
import { Arriving, useArrivesOnMount } from "@lervo/ui";

import styles from "../Frame/Frame.module.css";

/**
 * The window's frame, whose parts fade in once as the launch view leaves (ADE motion, "Launch"): the
 * sidebar and the first view's own parts. What they show while they fade in, such as the first
 * conversation placed or an image read then, fades on their clock alone, never again inside them.
 */
export function FrameBox(props: { folded: boolean; children: ReactNode }) {
  const { arriving, holder } = useArrivesOnMount<HTMLDivElement>();
  return (
    <div ref={holder} className={styles.frame} data-sidebar={props.folded ? "folded" : undefined}>
      <Arriving.Provider value={arriving}>{props.children}</Arriving.Provider>
    </div>
  );
}
