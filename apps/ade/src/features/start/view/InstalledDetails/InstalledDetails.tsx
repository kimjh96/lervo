import type { ProjectTerminalHooks } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import { HookDetails } from "../HookDetails/HookDetails";

type Hooks = Extract<ProjectTerminalHooks, { status: "installed" }>;

/** The files Lervo changed, the review a provider asks for, and any step after the write that failed. */
export function InstalledDetails(props: { root: string; hooks: Hooks }) {
  const { changedPaths, committedPaths, activation, unfinished, backupId } = props.hooks;
  return (
    <HookDetails root={props.root} paths={changedPaths}>
      {/* The core writes this sentence, since only it knows what each provider asks. */}
      <p>{activation.requiredOnce.instruction}</p>
      {/* motion: Fixed parts */}
      {committedPaths.length === 0 || backupId === null ? null : (
        <p>
          <FormattedMessage id="start.addedHooks.undoCommitted" />
        </p>
      )}
      {unfinished.map(({ code, detail }) => (
        <p key={code}>
          <FormattedMessage id="start.addedHooks.unfinished" values={{ code, detail }} />
        </p>
      ))}
    </HookDetails>
  );
}
