import { ViewPresence } from "@lervo/ui";

import { ImageOpener } from "../../../conversation";
import { startView, useFirstRun } from "../first-run";
import { FirstRunWelcome, useFirstRunWelcome } from "../FirstRunWelcome/LazyFirstRunWelcome";
import { StartForm } from "../StartForm/StartForm";

/**
 * The start screen: one instruction and the agent, in the switcher's project; Lervo does the rest. Images
 * pasted with the instruction wait above it and go with the first message (image mockup,
 * "5"); other files pasted or dropped wait beside them and go as their paths (file mockup, "5").
 */
export function StartScreen() {
  const firstRun = useFirstRun();
  // Until the core's lists, or kept lists with a project, arrive, whether this is the first run is
  // unknown, so nothing shows rather than a screen that the lists would then replace and move. The
  // welcome's own chunk waits the same way.
  const view = startView(firstRun, useFirstRunWelcome(firstRun.active));
  // Adding the first project changes the view to the usual start screen (ADE motion, "Changing
  // views").
  return (
    <ViewPresence view={view}>
      {/* motion: Changing views */}
      {view === "unknown" ? null : view === "first-run" ? (
        <FirstRunWelcome />
      ) : (
        <ImageOpener>
          <StartForm />
        </ImageOpener>
      )}
    </ViewPresence>
  );
}
