// The first run's capture scenes: the welcome over a core with no project
// (`capture-window.mjs --core without-projects`), at rest and with a folder held over the window.

import { nextPaint, waitFor, type Report } from "./page";

/** The first run's choices, named by the welcome as a screen reader names them. */
const CARD = 'main [role="group"][aria-label="Welcome to Lervo"]';
/** What the card carries while a folder is held over the window. */
const LIT = "[data-lit]";
/** Longer than any of the welcome's own motions, so a capture holds the settled screen. */
const REST_MS = 1_000;

async function rested(): Promise<Report> {
  await new Promise((resolve) => setTimeout(resolve, REST_MS));
  await nextPaint();
  return { lit: document.querySelector(CARD + LIT) !== null };
}

/** The welcome with its choices, at rest. */
export async function firstRun(): Promise<Report> {
  await waitFor(() => document.querySelector(CARD));
  return rested();
}

/**
 * The welcome with a folder held over the window. The page hears the event the shell sends for a
 * real drag, so the card lights through the app's own path and no pointer moves.
 */
export async function firstRunLit(): Promise<Report> {
  await firstRun();
  const [{ emitTo, TauriEvent }, { getCurrentWebview }] = await Promise.all([
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/webview"),
  ]);
  await emitTo({ kind: "Webview", label: getCurrentWebview().label }, TauriEvent.DRAG_ENTER, {
    paths: ["/Users/lervo/projects/website"],
    position: { x: 0, y: 0 },
  });
  await waitFor(() => document.querySelector(CARD + LIT));
  return rested();
}
