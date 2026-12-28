// The busy conversations of the interface harness (ADE performance, "Measurement"): rows keep
// arriving at the live end of the long conversation, or one long reply keeps growing there, while
// the driver reads the window's memory.
// ADE 0.27.12 kept about 14 MB for each arriving row, and no scenario let rows arrive for long
// enough to show it (pli_6e4f7888).

import { HISTORY, LOG, openWorkspace, replyField, startScreen, type, waitFor } from "./page";
import type { Report } from "./page";

/** How long rows arrive, or a reply grows: long enough for the driver to read a level before and after. */
const BUSY_MS = 45_000;
/** A message each half second; the scripted provider answers each with itself, so two rows. */
const SEND_INTERVAL_MS = 500;
/** The scripted provider answers this with one reply that grows until it is stopped. */
const GROWING_REPLY = "slow";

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

/** The long conversation, open at its live end, with its reply field focused. */
async function openLong(): Promise<{ field: HTMLTextAreaElement; log: HTMLElement }> {
  await startScreen();
  await openWorkspace(HISTORY);
  const field = await replyField();
  const log = await waitFor(() => document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`));
  field.focus();
  return { field, log };
}

async function send(field: HTMLTextAreaElement, text: string): Promise<void> {
  await type(field, text);
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function busyConversation(): Promise<Report> {
  const { field, log } = await openLong();
  const until = performance.now() + BUSY_MS;
  let sent = 0;
  while (performance.now() < until) {
    sent += 1;
    await send(field, `Message ${String(sent)} of a busy conversation`);
    await pause(SEND_INTERVAL_MS);
  }
  // The newest row names the last message, or the rows did not arrive and the figures prove nothing.
  await waitFor(() => (newestText(log).includes(`Message ${String(sent)} `) ? true : null)).catch(
    () => {
      throw new Error(notShown(sent, field, log));
    },
  );
  return { messagesSent: sent, busyMs: BUSY_MS };
}

/** One reply that grows for as long: each new height of its row was a new picture of it all. */
export async function growingReply(): Promise<Report> {
  const { field, log } = await openLong();
  await send(field, GROWING_REPLY);
  await pause(BUSY_MS / 2);
  const halfway = newestText(log).length;
  await pause(BUSY_MS / 2);
  const grown = newestText(log).length;
  // A reply that stopped, or never came, held no memory the figures could show.
  if (grown <= halfway)
    throw new Error(`measure_reply_not_growing: ${JSON.stringify({ halfway, grown })}`);
  return { replyCharacters: grown, busyMs: BUSY_MS };
}
