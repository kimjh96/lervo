// The open failure in the real window (ADE sessions, "Reopening a conversation"; pli_1e55e429):
// the card that says what Lervo could not do, over the conversation. The scene fails nothing
// itself. Whoever runs it serves the scripted core `without-provider`, so resuming the seeded
// session fails over the rows its index saved;
// or serves it with its provider, waits for the scene's first report that the conversation shows,
// and then serves one `without-provider` in its place, so the reconnect fails over shown rows.

import { HISTORY } from "./earlier";
import { LOG, nextPaint, openWorkspace, type Report, rounded, waitFor } from "./page";

/** How long the conversation or the failure takes to show at most, past the open's deadline. */
const SHOWN_MS = 60_000;
/** How long the scene waits for its runner to replace the core and the reconnect to fail. */
const RECONNECT_MS = 90_000;
/** How long after the card shows it is read: several times its motion's length. */
const SETTLE_MS = 1_000;

/**
 * The open's failure card: an alert in the window's content, outside the log, where only an
 * earlier read's line shows. The sidebar's alerts are not the open's: while the runner replaced
 * the core, the light reconnect first read the sidebar's "could not load the workspaces" (o2,
 * 2026-12-15; pli_1e55e429).
 */
function failure(): HTMLElement | null {
  const alerts = document.querySelectorAll<HTMLElement>('main [role="alert"]');
  return [...alerts].find((alert) => alert.closest(LOG) === null) ?? null;
}

/** The conversation's log once it has placed rows. */
function conversation(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`);
}

/**
 * Opens the seeded conversation in `theme` and waits for the open's failure card. When the rows
 * show first, it reports so through `measure_report` for its runner to replace the core, and then
 * waits for the reconnect's card. It reports the card's text and the rows still shown beside it.
 */
export async function openFailure(theme: "light" | "dark", scenario: string): Promise<Report> {
  document.documentElement.dataset.theme = theme;
  const opened = performance.now();
  await openWorkspace(HISTORY);
  await waitFor(() => failure() ?? conversation(), SHOWN_MS);
  const rowsShownMs = rounded((await nextPaint()) - opened);
  const rowsBefore = conversation()?.querySelectorAll("[data-placed]").length ?? 0;
  if (failure() === null) {
    const { invoke } = await import("@tauri-apps/api/core");
    const shown = { scenario, theme, view: "conversation", rowsShownMs, rowsBefore };
    await invoke("measure_report", { report: JSON.stringify(shown) });
  }
  const card = await waitFor(failure, RECONNECT_MS);
  const failedMs = rounded((await nextPaint()) - opened);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  await nextPaint();
  return {
    theme,
    view: "failed",
    rowsShownMs,
    failedMs,
    rowsBefore,
    rowsAfter: conversation()?.querySelectorAll("[data-placed]").length ?? 0,
    failureText: card.textContent.trim(),
  };
}
