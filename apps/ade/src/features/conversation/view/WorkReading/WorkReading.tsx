import { type ReactNode, useMemo } from "react";

import { useApplicationCommands } from "../../../../ports";
import { backedWorkReader } from "../../model/backed-work";
import { BackedWorkProvider } from "../mention-judgment";
import { useBothKnow } from "../use-both-know";

/**
 * Gives the conversation its reader of backed work. Only a core that advertises `work.read`,
 * through a session host whose contract knows its result, opens a backed name's work.
 */
export function WorkReading(props: { workspaceId: string | null; children: ReactNode }) {
  const { workspaceId } = props;
  const commands = useApplicationCommands();
  const readsWork = useBothKnow("workRead", "work.read");
  const read = useMemo(
    () => (workspaceId === null || !readsWork ? null : backedWorkReader(commands, workspaceId)),
    [commands, workspaceId, readsWork],
  );
  return <BackedWorkProvider value={read}>{props.children}</BackedWorkProvider>;
}
