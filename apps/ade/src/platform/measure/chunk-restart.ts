// A view whose chunk could not load, in the real window, and the restart that loads it
// (pli_6500794a). The harness builds the window once without the conversation's chunk and once
// with it, starts the first through LaunchServices, and moves the second over its program once the
// failure is reported, as an install replaces a bundle under a running window. This scene opens the
// conversation, reports what shows, and presses Restart; the relaunched window runs the scene again
// and reports the conversation it shows.

import { VIEW_UNAVAILABLE } from "../../chunks";
import { HISTORY } from "./earlier";
import { LOG, nextPaint, openWorkspace, type Report, rounded, waitFor } from "./page";

/** The alerts the window shows where something failed, the view's own among them. */
const ALERT = '[role="alert"]';
/**
 * How long the failure stays on screen before the scene presses Restart: the harness reads the
 * report, takes the window's picture, and moves the new program into place in this time.
 */
const RESTART_AFTER_MS = 20_000;
/** How long a window whose restart started nothing is given to say so. */
const RESTART_ANSWER_MS = 10_000;

/** The view's failure line, the alert that names `VIEW_UNAVAILABLE`, once it shows. */
function failure(): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>(ALERT)].find((alert) =>
      (alert.textContent ?? "").includes(VIEW_UNAVAILABLE),
    ) ?? null
  );
}

/** The conversation, once its list is placed. */
function conversation(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`);
}

/**
 * Opens the scripted conversation and reports what shows. A failure is reported at once, through
 * the shell, then Restart is pressed after `RESTART_AFTER_MS`; this process then ends, so the
 * report returned names only a restart that left the window running, with the line it showed.
 */
export async function chunkRestart(theme: "light" | "dark", scenario: string): Promise<Report> {
  document.documentElement.dataset.theme = theme;
  const opened = performance.now();
  await openWorkspace(HISTORY);
  const shown = await waitFor(() => conversation() ?? failure());
  const shownMs = rounded((await nextPaint()) - opened);
  if (shown.matches(LOG)) return { theme, view: "loaded", shownMs };
  const { invoke } = await import("@tauri-apps/api/core");
  const failed = { scenario, theme, view: "failed", shownMs, line: shown.textContent ?? "" };
  await invoke("measure_report", { report: JSON.stringify(failed) });
  await new Promise((resolve) => setTimeout(resolve, RESTART_AFTER_MS));
  const restart = shown.parentElement?.querySelector<HTMLButtonElement>("button");
  if (restart === null || restart === undefined) return { ...failed, restart: "missing" };
  restart.click();
  await new Promise((resolve) => setTimeout(resolve, RESTART_ANSWER_MS));
  return { ...failed, restart: "window kept running", line: failure()?.textContent ?? "" };
}
