// Capture scenes (ADE craft rules, 17). Each one stages a state of the window over the scripted
// core, waits until it has settled, and reports the window's number, so
// `scripts/capture-window.mjs` captures that window alone with `screencapture -l`. The shell opens
// the window in the appearance `LERVO_ADE_APPEARANCE` names, native material included, so a
// scene is captured in light and dark without touching the system's appearance.

import {
  LOG,
  nextPaint,
  openWorkspace,
  type Report,
  replyField,
  startScreen,
  waitFor,
} from "./page";

/** Past the view's crossing, the list's placing, and the launch view's leaving. */
const SETTLE_MS = 1_200;

/** The start screen as it opens: the workspace list and the input card. */
async function start(): Promise<void> {
  await startScreen();
}

/** The 100,000-item conversation, placed at its end (the #1175 fix keeps it inside the window). */
async function longConversation(): Promise<void> {
  await startScreen();
  await openWorkspace("Design the desktop app");
  await replyField();
  await waitFor(() => document.querySelector(`${LOG}:has([data-placed])`));
}

export const captureScenes: Record<string, () => Promise<void>> = {
  "capture-start": start,
  "capture-long-conversation": longConversation,
};

/** Stages `scene`, lets it settle, and names the window to capture and the appearance it shows. */
export async function capture(scene: () => Promise<void>): Promise<Report> {
  await scene();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  await nextPaint();
  const { invoke } = await import("@tauri-apps/api/core");
  const windowNumber = await invoke<number>("measure_window");
  return {
    windowNumber,
    appearance: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  };
}
