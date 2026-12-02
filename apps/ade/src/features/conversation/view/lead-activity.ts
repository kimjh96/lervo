// The lead's words on the working line (Lervo ADE rooms, "The working line").
import { useIntl } from "react-intl";
import { useShallow } from "zustand/react/shallow";

import { useWorkspaceStore } from "../../workspaces";
import { activityOf, onWorkingLine } from "../model/activity";
import { useConversationStore } from "../model/store";
import { activityGroup, activityText } from "./messages";

/** What the lead does, as the working line words and groups it. */
export interface LeadActivity {
  readonly text: string;
  readonly group: string;
  readonly retrying: boolean;
}

/**
 * What the lead's session does, or null when the line shows nothing for it: while the core creates
 * the workspace, while the turn stops, while a message waits for the agent to start again, while
 * it works, and while it compacts at rest.
 */
export function useLeadActivity(input: {
  sessionId: string | null;
  stopping: boolean;
  /**
   * A reply on its way: one written during a stop waits for the agent to start again, and one the
   * card held when the app ended is asked after.
   */
  holding?: "sending" | "starting" | "checking" | null;
}): LeadActivity | null {
  const { sessionId, stopping } = input;
  const holding = input.holding ?? null;
  const intl = useIntl();
  const session = useWorkspaceStore((store) =>
    sessionId === null ? undefined : store.activities[sessionId],
  );
  const shown = useWorkspaceStore(
    (store) => sessionId !== null && onWorkingLine(store.statuses[sessionId], session),
  );
  const activity = useConversationStore(useShallow((store) => activityOf(store.window, session)));
  if (sessionId !== null && !shown && holding === null) return null;
  const doing =
    sessionId === null
      ? { kind: "starting" as const }
      : stopping
        ? { kind: "stopping" as const }
        : holding === "starting"
          ? { kind: "reopening" as const }
          : holding === "sending"
            ? { kind: "sending" as const }
            : holding === "checking"
              ? { kind: "checking" as const }
              : activity;
  return {
    text: activityText(intl, doing),
    group: activityGroup(intl, doing),
    retrying: doing.kind === "retrying",
  };
}
