// The catalog's demos of what comes and goes: a presence that fades, glass that rises, and whole
// views that cross (ADE motion, "Coming and going" and "Changing views").
import { useState } from "react";

import { Button } from "../src/ui/Button";
import { FloatingButton } from "../src/ui/FloatingButton";
import { Presence } from "../src/ui/Presence";
import { ViewPresence } from "../src/ui/ViewPresence";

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

export function ViewPresenceDemo() {
  const [view, setView] = useState<"start" | "workspace">("start");
  return (
    <div style={{ display: "grid", gap: "var(--space-12)", justifyItems: "start" }}>
      <Button variant="quiet" onClick={() => setView(view === "start" ? "workspace" : "start")}>
        Change the view
      </Button>
      <div style={{ display: "flex", width: "320px", height: "96px" }}>
        <ViewPresence view={view}>
          {view === "start" ? <p>What should Lervo do?</p> : <p>Fix the flaky test</p>}
        </ViewPresence>
      </div>
    </div>
  );
}
