import { type ReactNode, useContext, useState } from "react";
import { Arriving, useArrivesOnMount } from "@lervo/ui";

import styles from "./ArrivingGroup.module.css";

/**
 * A column whose parts appear together, each where it rests: they fade in once as the group mounts,
 * on one clock, and none opens its own space or fades again inside it (ADE motion, "Launch"). In a
 * holder that still arrives, the holder's clock is theirs.
 */
export function ArrivingGroup(props: { children: ReactNode }) {
  const holderArrives = useContext(Arriving);
  const [alone] = useState(!holderArrives);
  const { arriving, holder } = useArrivesOnMount<HTMLDivElement>();
  return (
    <div ref={holder} className={styles.group} data-alone={alone ? "" : undefined}>
      <Arriving.Provider value={arriving || holderArrives}>{props.children}</Arriving.Provider>
    </div>
  );
}
