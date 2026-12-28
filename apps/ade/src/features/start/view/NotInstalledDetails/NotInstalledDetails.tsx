import type { ProjectTerminalHooks } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import { HookDetails } from "../HookDetails/HookDetails";

type Hooks = Extract<ProjectTerminalHooks, { status: "not_installed" }>;

/** Why no hook file changed: the files Lervo could not merge, its reason, and what to do next. */
export function NotInstalledDetails(props: { root: string; hooks: Hooks }) {
  const { blockers, detail, ownerRelease, retry } = props.hooks;
  const next =
    ownerRelease !== null
      ? { id: "start.addedHooks.nextHeld" }
      : blockers.length > 0
        ? { id: "start.addedHooks.nextBlocked" }
        : retry === null
          ? { id: "start.addedHooks.nextDifferent" }
          : { id: "start.addedHooks.nextRetry" };
  return (
    <HookDetails root={props.root} paths={[...new Set(blockers.map((blocker) => blocker.path))]}>
      {blockers.map(({ code, path }) => (
        <p key={`${code} ${path}`}>
          <FormattedMessage id="start.addedHooks.blocked" values={{ path, code }} />
        </p>
      ))}
      {/* motion: Fixed parts */}
      {detail === null ? null : <p>{detail}</p>}
      <p>
        <FormattedMessage {...next} />
      </p>
    </HookDetails>
  );
}
