// The busy conversation of the interface harness (ADE performance, "Measurement"): rows keep
// arriving at the live end of the long conversation while the driver reads the window's memory.
// ADE 0.27.12 kept about 14 MB for each arriving row, and no scenario let rows arrive for long
// enough to show it (pli_6e4f7888).

import { HISTORY, LOG, openWorkspace, replyField, startScreen, type, waitFor } from "./page";
import type { Report } from "./page";

/** How long rows arrive: long enough for the driver to read a level before and after. */
const BUSY_MS = 45_000;
/** A message each half second; the scripted provider answers each with itself, so two rows. */
const SEND_INTERVAL_MS = 500;

/** What the newest row that shows something says; a turn's end is a row that draws nothing. */
function newestText(log: HTMLElement): string {
  return [...log.querySelectorAll("[data-index]:not([data-silent])")].at(-1)?.textContent ?? "";
}

/** The failure of a last message that never showed, with what the window held in its place. */
function notShown(sent: number, field: HTMLTextAreaElement, log: HTMLElement): string {
  const said = document.querySelector('main [role="alert"]')?.textContent ?? "";
  const held = {
    sent,
    newest: newestText(log).slice(0, 80),
    field: field.value,
    fieldInPage: field.isConnected,
    logInPage: log.isConnected,
    fromEndPx: Math.round(log.scrollHeight - log.clientHeight - log.scrollTop),
    alert: said,
  };
  return `measure_message_not_shown: ${JSON.stringify(held)}`;
}

export async function busyConversation(): Promise<Report> {
  await startScreen();
  await openWorkspace(HISTORY);
  const field = await replyField();
  const log = await waitFor(() => document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`));
  field.focus();
  const until = performance.now() + BUSY_MS;
  let sent = 0;
  while (performance.now() < until) {
    sent += 1;
    await type(field, `Message ${String(sent)} of a busy conversation`);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, SEND_INTERVAL_MS));
  }
  // The newest row names the last message, or the rows did not arrive and the figures prove nothing.
  await waitFor(() => (newestText(log).includes(`Message ${String(sent)} `) ? true : null)).catch(
    () => {
      throw new Error(notShown(sent, field, log));
    },
  );
  return { messagesSent: sent, busyMs: BUSY_MS };
}
