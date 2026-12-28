import { PopoverScroll } from "@lervo/ui";
import { OpenedPopover } from "../OpenedPopover/OpenedPopover";

/** A popover of `rows` rows, which scroll inside its glass once they are too many. */
export function PopoverScrollDemo(props: { rows: number }) {
  return (
    <OpenedPopover side="above" opener={`Working on ${String(props.rows)}`}>
      <PopoverScroll>
        {Array.from({ length: props.rows }, (_, at) => (
          <p key={at} style={{ margin: 0, padding: "var(--space-4) var(--space-8)" }}>
            Task {at + 1}
          </p>
        ))}
      </PopoverScroll>
    </OpenedPopover>
  );
}
