import { useState } from "react";
import { Button, Presence } from "@lervo/ui";

export function PresenceDemo() {
  const [shown, setShown] = useState(true);
  return (
    <span style={{ display: "inline-flex", gap: "var(--space-12)", alignItems: "center" }}>
      <Button variant="quiet" onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </Button>
      <Presence as="span">{shown ? "Restarted the session host" : null}</Presence>
    </span>
  );
}
