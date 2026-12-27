// The capture scenes of what waits in an input card: a file dropped on the window, which waits in
// the start screen's card or in an open conversation's reply card.

import { dragOver } from "./drag-over";
import {
  HISTORY,
  nextPaint,
  openWorkspace,
  replyField,
  startScreen,
  waitFor,
  type Report,
} from "./page";

/** A file that every Mac holds and that names no person. The scene only shows it. */
const FILE = { folder: "/System/Library/CoreServices", name: "SystemVersion.plist" };

/** Longer than the tray's opening, so a capture holds the settled card. */
const REST_MS = 1_000;

/** Far past the moment the page starts to hear drags; past it, the scene fails and says so. */
const HOLD_LIMIT_MS = 15_000;

/** The card while it shows that it takes the file held over the window. */
const takingCard = () => document.querySelector("main [data-dropping]");

/**
 * Holds the file over the window until the card takes it. The page starts to hear drags some time
 * after its first view shows, so an earlier drop would be lost.
 */
async function held(path: string): Promise<void> {
  const deadline = performance.now() + HOLD_LIMIT_MS;
  while (takingCard() === null) {
    if (performance.now() > deadline) throw new Error("measure_drag_not_heard");
    await dragOver("enter", path);
    await nextPaint();
  }
}

/** Drops the file on the window and waits until the card shows it. */
async function dropped(): Promise<Report> {
  const path = `${FILE.folder}/${FILE.name}`;
  await held(path);
  await dragOver("drop", path);
  await waitFor(
    () => document.querySelector("main")?.textContent?.includes(FILE.name) === true || null,
  );
  await new Promise((resolve) => setTimeout(resolve, REST_MS));
  await nextPaint();
  return { waits: FILE.name };
}

/** A file waits in the start screen's card. */
export async function waitingInStart(): Promise<Report> {
  await startScreen();
  await waitFor(() => document.querySelector("main textarea"));
  return dropped();
}

/** A file waits in an open conversation's reply card. */
export async function waitingInReply(): Promise<Report> {
  await startScreen();
  await openWorkspace(HISTORY);
  await replyField();
  return dropped();
}
