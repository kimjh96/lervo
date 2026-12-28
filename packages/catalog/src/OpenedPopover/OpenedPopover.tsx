import { type ReactNode, useRef, useState } from "react";
import { Button, Popover, usePopover } from "@lervo/ui";

/** A control named `opener` and the popover it opens, which holds `children`. */
export function OpenedPopover(props: {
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
