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
 * the workspace, while the turn stops, while it works, and while it compacts at rest.
 */
export function useLeadActivity(input: {
  sessionId: string | null;
  stopping: boolean;
}): LeadActivity | null {
  const { sessionId, stopping } = input;
  const intl = useIntl();
  const session = useWorkspaceStore((store) =>
    sessionId === null ? undefined : store.activities[sessionId],
  );
  const shown = useWorkspaceStore(
    (store) => sessionId !== null && onWorkingLine(store.statuses[sessionId], session),
  );
  const activity = useConversationStore(useShallow((store) => activityOf(store.window, session)));
  if (sessionId !== null && !shown) return null;
  const doing =
    sessionId === null
      ? { kind: "starting" as const }
      : stopping
        ? { kind: "stopping" as const }
        : activity;
  return {
    text: activityText(intl, doing),
    group: activityGroup(intl, doing),
    retrying: doing.kind === "retrying",
  };
}
