import type { ReactNode } from "react";

import { useResizeSpace } from "../motion";
import { Presence, SpaceAround } from "../Presence";
import { DisclosureOpen } from "./disclosure-open";

/**
 * A line that opens and closes what it says more about, in place under it (ADE motion,
 * "Disclosure"). It owns the whole motion: the caret the line holds (`DisclosureCaret`), the space
 * the details take, and their fade start together and run on one clock, so a view gives only
 * whether it is open. It answers a press at once, and details already open when it mounts, such as
 * in loaded history, show without motion. It draws no box: the view lays out the line and the
 * details, and the control in the line carries `aria-expanded`.
 */
export function Disclosure(props: {
  open: boolean;
  /** What is pressed, with a `DisclosureCaret` in it; absent where the line stands elsewhere. */
  line?: ReactNode;
  /** The details. */
  children: ReactNode;
  /**
   * The details show their beginning while closed, such as a long message's first two lines: they
   * stay mounted, the view folds them, and only their height moves. What comes, goes, or changes
   * among them, such as the whole message once it is read, fades and moves no space of its own.
   */
  folds?: boolean | undefined;
}) {
  const { open, folds = false } = props;
  const space = useResizeSpace<HTMLDivElement>();
  return (
    <DisclosureOpen value={open}>
      {props.line}
      {/* motion: Fixed parts */}
      {folds ? (
        <SpaceAround value>
          <div ref={space}>{props.children}</div>
        </SpaceAround>
      ) : (
        <Presence dwell={false} enterOnMount={false}>
          {/* A caret among the details, as beside each opened footer notice, stays as it was while
              they leave: nothing inside them moves on its own. */}
          {open ? <DisclosureOpen value>{props.children}</DisclosureOpen> : null}
        </Presence>
      )}
    </DisclosureOpen>
  );
}
