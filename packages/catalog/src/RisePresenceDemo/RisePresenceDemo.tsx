import { useState } from "react";
import { Button, FloatingButton, Presence } from "@lervo/ui";

/** Glass that rises and closes by its glass, and turns around when it comes back mid-leaving. */
export function RisePresenceDemo() {
  const [shown, setShown] = useState(true);
  return (
    <span style={{ display: "inline-flex", gap: "var(--space-12)", alignItems: "center" }}>
      <Button variant="quiet" onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </Button>
      <Presence arrival="rise" as="span">
        {shown ? <FloatingButton onClick={() => {}}>Jump to latest</FloatingButton> : null}
      </Presence>
    </span>
  );
}
