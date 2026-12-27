// The scenes `scripts/capture-window.mjs` captures in the real window (ADE craft rules, 17). The
// shell opens a capture's window in the appearance its scenario names, native material included,
// so a scene sets no theme of its own: it stages its state, waits for it to paint, and reports what
// the page shows, which the script checks before it keeps a frame.

import { firstRun, firstRunLit } from "./first-run";
import { startScreen, type Report } from "./page";
import {
  folderLeft,
  foldersUnread,
  HOLDS_ONLY_COPY,
  PARTLY_REMOVED,
  removalRefused,
  UNREADABLE,
  type WindowSize,
} from "./removal";

/** The appearance the page shows, as the window's own appearance gives it to the stylesheet. */
const appearance = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

/** The start screen, once it has painted. */
async function start(): Promise<Report> {
  await startScreen();
  return { appearance: appearance() };
}

/** A scene that reports what it staged and the appearance it shows in. */
const shown = (scene: () => Promise<Report>) => async (): Promise<Report> => ({
  ...(await scene()),
  appearance: appearance(),
});

/** One scene in light and dark, in the window as it opens and at its smallest. */
function everyWindow(
  name: string,
  scene: (size: WindowSize) => Promise<Report>,
): Record<string, () => Promise<Report>> {
  const opened = shown(() => scene("opened"));
  const smallest = shown(() => scene("smallest"));
  return {
    [`${name}-light`]: opened,
    [`${name}-dark`]: opened,
    [`${name}-smallest-light`]: smallest,
    [`${name}-smallest-dark`]: smallest,
  };
}

/** Each capture scene, by the scenario name the shell's window opens with. */
export const captureScenes: Record<string, () => Promise<Report>> = {
  "start-light": start,
  "start-dark": start,
  "first-run-light": shown(firstRun),
  "first-run-dark": shown(firstRun),
  "first-run-lit-light": shown(firstRunLit),
  "first-run-lit-dark": shown(firstRunLit),
  ...everyWindow("removal-refused", (size) => removalRefused(HOLDS_ONLY_COPY, size)),
  ...everyWindow("partly-removed", (size) => removalRefused(PARTLY_REMOVED, size)),
  ...everyWindow("folder-left", folderLeft),
  ...everyWindow("removal-unread", (size) => removalRefused(UNREADABLE, size)),
  ...everyWindow("folders-unread", (size) => foldersUnread(size)),
  ...everyWindow("members-unknown", (size) => foldersUnread(size, true)),
};
