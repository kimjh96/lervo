// The catalog's demos of the shared floating surfaces that hang from what opened them or dock over
// the conversation.
import { useRef, useState } from "react";

import { Button } from "../src/ui/Button";
import { FloatingCard } from "../src/ui/FloatingCard";
import { Popover, usePopover } from "../src/ui/Popover";

/** A popover under the control that opens it, as a mention's popover hangs under its name. */
export function PopoverDemo(props: { side?: "below" | "above" }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLSpanElement>(null);
  const popover = usePopover(open, { side: props.side ?? "below" });
  return (
    <span ref={opener}>
      <Button
        variant="secondary"
        onClick={() => {
          if (opener.current !== null) popover.hang(opener.current);
          setOpen((shown) => !shown);
        }}
      >
        {props.side === "above" ? "Working on 3" : "@Mira"}
      </Button>
      <Popover popover={popover} opener={opener} onDismiss={() => setOpen(false)} role="tooltip">
        <p style={{ margin: 0, padding: "var(--space-8) var(--space-12)" }}>
          Mira took the audit at 14:39.
        </p>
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
