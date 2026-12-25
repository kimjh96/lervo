import { useLayoutEffect, useMemo } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { Button, InlineAlert, Popover, useOpenerThere, usePopover } from "@lervo/ui";

import styles from "./RemovalRefusal.module.css";

/** The refusals a person can act on; any other code shows the generic text with the code. */
const failureMessages: Readonly<Record<string, MessageDescriptor>> = {
  workspace_in_use: { id: "workspace.retire.failed.workspace_in_use" },
  workspace_has_changes: { id: "workspace.retire.failed.workspace_has_changes" },
  workspace_changes_not_kept: { id: "workspace.retire.failed.workspace_changes_not_kept" },
  workspace_nested_repository: { id: "workspace.retire.failed.workspace_nested_repository" },
  workspace_holds_only_copy: { id: "workspace.retire.failed.workspace_holds_only_copy" },
  session_stop_timeout: { id: "workspace.retire.failed.session_stop_timeout" },
  workspace_integration_pending: { id: "workspace.retire.failed.workspace_integration_pending" },
  workspace_worktree_unresolved: { id: "workspace.retire.failed.workspace_worktree_unresolved" },
  workspace_partly_removed: { id: "workspace.retire.failed.workspace_partly_removed" },
  worktrees_unreadable: { id: "workspace.retire.failed.worktrees_unreadable" },
  work_not_handed_on: { id: "workspace.retire.failed.work_not_handed_on" },
  application_timeout: { id: "workspace.retire.failed.application_timeout" },
  application_unavailable: { id: "workspace.retire.failed.application_unavailable" },
};

/** A refused removal: its code, and whether the focus was nowhere or on the question as it came. */
export interface Refusal {
  readonly code: string;
  readonly focusLost: boolean;
}

/**
 * Why the workspace was not removed, in a popover under the header's controls (Lervo ADE sessions,
 * "Retiring a workspace"). It takes no room in the header, so a sentence of any length reads whole
 * and moves neither the title nor the controls. Escape or a press elsewhere closes it. The pressed
 * Remove leaves with the question, so when the focus is nowhere or still on the question the
 * controls take it back and the popover takes it from them; a person who went on to type keeps the
 * focus.
 */
export function RemovalRefusal(props: {
  /** Null while nothing was refused. */
  refusal: Refusal | null;
  /** The controls it hangs from once they are at rest, or null while none are on the page. */
  controls: HTMLElement | null;
  onDismiss: () => void;
  onRemoveWithChanges: () => void;
}) {
  const intl = useIntl();
  const { refusal, controls } = props;
  const code = refusal?.code ?? "";
  const focusLost = refusal?.focusLost === true;
  // `controls` can still name a group that is fading out, or that leaves in this very commit. The
  // refusal waits for the group that takes its place.
  const there = useOpenerThere(refusal === null ? null : controls);
  const popover = usePopover(there);
  const opener = useMemo(() => ({ current: controls }), [controls]);
  const { hang } = popover;
  // Before the frame that shows it, so it never shows where it hung the last time.
  useLayoutEffect(() => {
    if (!there || controls === null) return;
    if (focusLost) controls.querySelector("button")?.focus({ preventScroll: true });
    hang(controls);
    // `hang` is new in every render and always does the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [there, controls, focusLost]);
  return (
    <Popover
      popover={popover}
      opener={opener}
      onDismiss={props.onDismiss}
      onAway={props.onDismiss}
      role="dialog"
      label={intl.formatMessage({ id: "workspace.retire.action" })}
      focusable={focusLost}
      className={styles.popover}
    >
      <InlineAlert size="meta">
        <FormattedMessage
          {...(failureMessages[code] ?? { id: "workspace.retire.failed.other" })}
          values={{ code }}
        />
      </InlineAlert>
      {/* The owner may remove it anyway; the core keeps a copy of the changes first. */}
      {/* motion: Overlays: command palette, menus, popovers */}
      {code === "workspace_has_changes" ? (
        <Button variant="secondary" onClick={props.onRemoveWithChanges}>
          <FormattedMessage id="workspace.retire.withChanges" />
        </Button>
      ) : null}
    </Popover>
  );
}
