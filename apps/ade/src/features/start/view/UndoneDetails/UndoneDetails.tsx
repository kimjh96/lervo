import type { ProjectTerminalHooks } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import { HookDetails } from "../HookDetails/HookDetails";

type Hooks = Extract<ProjectTerminalHooks, { status: "installed" }>;

/** What an undo leaves: the hold, and the files a first commit had already kept. */
export function UndoneDetails(props: { root: string; hooks: Hooks }) {
  return (
    <HookDetails root={props.root} paths={[]}>
      <p>
        <FormattedMessage id="start.addedHooks.held" />
      </p>
      {/* motion: Fixed parts */}
      {props.hooks.committedPaths.length === 0 ? null : (
        <p>
          <FormattedMessage id="start.addedHooks.leftToCommit" />
        </p>
      )}
    </HookDetails>
  );
}
