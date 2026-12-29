import type { AgentSummary } from "@lervo/session-host-contract";
import { useIntl } from "react-intl";
import { MarkCount, Presence } from "@lervo/ui";

import { AgentMark } from "../AgentMark/AgentMark";
import styles from "./PlaceFace.module.css";

export type StackedAgent = Pick<AgentSummary, "agentId" | "displayName" | "mark">;

/**
 * The largest count a place spells out. A larger one reads "9+": "+12" in the count's type is as
 * wide as a small mark's circle, which cut its sign and its last figure (Mira, pli_115e64f3).
 */
const COUNT_MOST = 9;

/**
 * What a place shows: its agent's mark, or the count over it, crossing as one turns into the other.
 * Each face stands in a block of its own, as tall as the face, inside its crossing layer, so the
 * face never sits on a line of the row's text (pli_27f0f3ef).
 */
export function PlaceFace(props: { agent: StackedAgent; count: number }) {
  const intl = useIntl();
  return (
    <Presence as="span" contentKey={props.count > 0 ? "count" : "mark"} enterOnMount={false} held>
      {props.count > 0 ? (
        <span className={styles.face}>
          <MarkCount>
            {props.count > COUNT_MOST
              ? intl.formatMessage({ id: "agents.morePast" }, { count: COUNT_MOST })
              : intl.formatMessage({ id: "agents.more" }, { count: props.count })}
          </MarkCount>
        </span>
      ) : (
        <span className={styles.face}>
          <AgentMark agent={props.agent} size="sm" />
        </span>
      )}
    </Presence>
  );
}
