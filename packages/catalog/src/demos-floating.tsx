// The catalog's demos of the shared floating surfaces that hang from what opened them or dock over
// the conversation.
import { type ReactNode, useRef, useState } from "react";
import { Button, FloatingCard, Popover, PopoverScroll, usePopover } from "@lervo/ui";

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

/** A control named `opener` and the popover it opens, which holds `children`. */
function OpenedPopover(props: {
  side: "below" | "above";
  opener: string;
  role?: "tooltip";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLSpanElement>(null);
  const popover = usePopover(open, { side: props.side });
  return (
    <span ref={opener}>
      <Button
        variant="secondary"
        onClick={() => {
          if (opener.current !== null) popover.hang(opener.current);
          setOpen((shown) => !shown);
        }}
      >
        {props.opener}
      </Button>
      <Popover
        popover={popover}
        opener={opener}
        onDismiss={() => setOpen(false)}
        onAway={() => setOpen(false)}
        role={props.role}
      >
        {props.children}
      </Popover>
    </span>
  );
}

/**
 * A floating card with a question, as the question card docks above the reply card: as wide as
 * its place, up to the start card's width, as the question card follows the reply card's.
 */
export function FloatingCardDemo() {
  return (
    <FloatingCard
      aria-label="Question"
      style={{
        width: "100%",
        maxWidth: "var(--layout-start-max-width)",
        padding: "var(--space-12) var(--space-10) var(--space-10) var(--space-16)",
      }}
    >
      <p style={{ margin: 0 }}>Which base should the fix build on?</p>
    </FloatingCard>
  );
}
