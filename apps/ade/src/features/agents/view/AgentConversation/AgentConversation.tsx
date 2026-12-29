import type { ReactNode } from "react";
import { useItemSpace } from "@lervo/ui";

import styles from "./AgentConversation.module.css";

export function AgentConversation(props: {
  arrived: boolean;
  leaving: boolean;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLDivElement>(props.arrived, props.leaving);
  return (
    <div
      ref={space}
      className={styles.conversation}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </div>
  );
}
