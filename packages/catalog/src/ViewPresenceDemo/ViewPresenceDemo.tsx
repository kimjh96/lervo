import { useState } from "react";
import { Button, ViewPresence } from "@lervo/ui";

export function ViewPresenceDemo() {
  const [view, setView] = useState<"start" | "workspace">("start");
  return (
    <div style={{ display: "grid", gap: "var(--space-12)", justifyItems: "start" }}>
      <Button variant="quiet" onClick={() => setView(view === "start" ? "workspace" : "start")}>
        Change the view
      </Button>
      <div
        style={{
          display: "flex",
          width: "var(--layout-panel-width)",
          height: "var(--size-demo)",
        }}
      >
        <ViewPresence view={view}>
          {view === "start" ? <p>What should Lervo do?</p> : <p>Fix the flaky test</p>}
        </ViewPresence>
      </div>
    </div>
  );
}
