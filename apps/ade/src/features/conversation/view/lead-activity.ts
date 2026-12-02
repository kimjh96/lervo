// The lead's words on the working line (Lervo ADE rooms, "The working line").
import { useIntl } from "react-intl";
import { useShallow } from "zustand/react/shallow";

import { useWorkspaceStore } from "../../workspaces";
import { activityOf, onWorkingLine } from "../model/activity";
import { useConversationStore } from "../model/store";
import { activityText } from "./messages";

/**
 * What the lead's session does, in the working line's words, or null when the line shows nothing
 * for it: while the core creates the workspace, while the turn stops, while it works, and while it
 * compacts at rest.
 */
export function useLeadActivity(input: {
  sessionId: string | null;
  stopping: boolean;
}): string | null {
  const { sessionId, stopping } = input;
  const intl = useIntl();
  const session = useWorkspaceStore((store) =>
    sessionId === null ? undefined : store.activities[sessionId],
  );
  const shown = useWorkspaceStore(
    (store) => sessionId !== null && onWorkingLine(store.statuses[sessionId], session),
  );
  const activity = useConversationStore(useShallow((store) => activityOf(store.window, session)));
  if (sessionId === null) return activityText(intl, { kind: "starting" });
  if (!shown) return null;
  return activityText(intl, stopping ? { kind: "stopping" } : activity);
}
