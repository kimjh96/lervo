import { useIntl } from "react-intl";
import { useShallow } from "zustand/react/shallow";
import { Presence, StatusRing } from "@lervo/ui";

import { useWorkspaceStore, type Workspace } from "../../../workspaces";
import { rowBackgroundAgents, rowMarks, rowWorkingAgents } from "../../model/decisions";
import { useAgentStore } from "../../model/store";
import { MarkStack } from "../MarkStack/MarkStack";
import styles from "./WorkingMarks.module.css";

/**
 * The agents working in a conversation, at the end of its row: their marks in one overlapping
 * group, as the conversation's header shows its participants, in one breathing working ring (ADE
 * motion, "Working status"). The owner could not tell a working row by its quieter, sweeping title
 * alone (2026-11-29), and separate marks read as a row of people rather than one group. The
 * marks come and go in their own place: a row whose first agent starts working opens their space
 * and fades them in, and the pin and fold beside them slide instead of jumping (owner, 2026-11-29).
 * Past three agents, the last place shows how many more there are, and the ring names every one.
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
  // Agents whose work runs on after their turn share the group; the ring breathes while any turn
  // runs, and stays still at its faintest while only such work does.
  const left = useWorkspaceStore(
    useShallow((store) =>
      rowBackgroundAgents(props.workspace, props.folded ?? [], store.statuses, store.backgrounds),
    ),
  );
  const agents = useAgentStore((store) => store.agents);
  const marks = rowMarks(working, left, agents);
  const names = new Intl.ListFormat(intl.locale, { type: "unit", style: "short" }).format(
    marks.named.map((agent) => agent.displayName),
  );
  const total = marks.named.length;
  return (
    <Presence as="span">
      {total === 0 ? null : (
        <span className={styles.marks}>
          <StatusRing
            tone={marks.turns ? "working" : "background"}
            label={
              marks.turns
                ? intl.formatMessage({ id: "agents.working" }, { names, count: total })
                : intl.formatMessage({ id: "agents.inBackground" }, { names, count: total })
            }
          >
            <MarkStack
              agents={marks.placed}
              count={marks.count}
              placeOf={(agent) => (working.includes(agent.agentId) ? "working" : "left")}
            />
          </StatusRing>
        </span>
      )}
    </Presence>
  );
}
