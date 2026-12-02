import { useIntl } from "react-intl";
import { useShallow } from "zustand/react/shallow";

import { Presence } from "../../../ui/Presence";
import { StatusRing } from "../../../ui/StatusRing";
import { useWorkspaceStore, type Workspace } from "../../workspaces";
import { rowWorkingAgents } from "../model/decisions";
import { useAgentStore } from "../model/store";
import { MarkStack } from "./MarkStack";
import styles from "./WorkingMarks.module.css";

/** The most marks a row shows; more working agents still show as the first three. */
const SHOWN = 3;

/**
 * The agents working in a conversation, at the end of its row: their marks in one overlapping
 * group, as the conversation's header shows its participants, in one breathing working ring (ADE
 * motion, "Working status"). The owner could not tell a working row by its quieter, sweeping title
 * alone (2026-11-29), and separate marks read as a row of people rather than one group. The
 * marks come and go in their own place: a row whose first agent starts working opens their space
 * and fades them in, and the pin and fold beside them slide instead of jumping (owner, 2026-11-29).
 */
export function WorkingMarks(props: {
  workspace: Workspace;
  /** The sub-conversations a fold hides, whose working agents the row shows too. */
  folded?: readonly Workspace[];
}) {
  const intl = useIntl();
  const working = useWorkspaceStore(
    useShallow((store) => rowWorkingAgents(props.workspace, props.folded ?? [], store.statuses)),
  );
  const agents = useAgentStore((store) => store.agents);
  const shown = working
    .map((agentId) => agents.find((agent) => agent.agentId === agentId))
    .filter((agent) => agent !== undefined)
    .slice(0, SHOWN);
  const names = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(
    shown.map((agent) => agent.displayName),
  );
  return (
    <Presence as="span">
      {shown.length === 0 ? null : (
        <span className={styles.marks}>
          <StatusRing
            tone="working"
            label={intl.formatMessage({ id: "agents.working" }, { names, count: shown.length })}
          >
            <MarkStack agents={shown} />
          </StatusRing>
        </span>
      )}
    </Presence>
  );
}
