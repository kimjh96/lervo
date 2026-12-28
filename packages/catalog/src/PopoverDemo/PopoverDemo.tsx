import { OpenedPopover } from "../OpenedPopover/OpenedPopover";

/** A popover under the control that opens it, as a mention's popover hangs under its name. */
export function PopoverDemo(props: { side?: "below" | "above" }) {
  const side = props.side ?? "below";
  return (
    <OpenedPopover side={side} opener={side === "above" ? "Working on 3" : "@Mira"} role="tooltip">
      <p style={{ margin: 0, padding: "var(--space-8) var(--space-12)" }}>
        Mira took the audit at 14:39.
      </p>
    </OpenedPopover>
  );
}
