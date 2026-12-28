import type { ReactNode } from "react";
import { Arriving, useArrivesOnMount } from "@lervo/ui";

import styles from "../Frame/Frame.module.css";

/**
 * The window's frame, which fades in once as the launch view leaves (ADE motion, "Launch"). What it
 * shows while it fades in, such as the first conversation placed or an image read then, fades on
 * its clock alone, never again inside it.
 */
export function FrameBox(props: { folded: boolean; children: ReactNode }) {
  const { arriving, ended } = useArrivesOnMount();
  return (
    <div
      className={styles.frame}
      data-sidebar={props.folded ? "folded" : undefined}
      onAnimationEnd={ended}
    >
      <Arriving.Provider value={arriving}>{props.children}</Arriving.Provider>
    </div>
  );
}
