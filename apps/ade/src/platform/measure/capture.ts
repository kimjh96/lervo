// The scenes `scripts/capture-window.mjs` captures in the real window (ADE craft rules, 17). The
// shell opens a capture's window in the appearance its scenario names, native material included,
// so a scene sets no theme of its own: it stages its state, waits for it to paint, and reports what
// the page shows, which the script checks before it keeps a frame.

import { startScreen, type Report } from "./page";
import { removalRefused } from "./removal-refused";

/** The appearance the page shows, as the window's own appearance gives it to the stylesheet. */
const appearance = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

/** The start screen, once it has painted. */
async function start(): Promise<Report> {
  await startScreen();
  return { appearance: appearance() };
}

/** The header after a refused removal, in the window as it opens or at its smallest. */
const refused = (size: "opened" | "smallest") => async (): Promise<Report> => ({
  ...(await removalRefused(size)),
  appearance: appearance(),
});

/** Each capture scene, by the scenario name the shell's window opens with. */
export const captureScenes: Record<string, () => Promise<Report>> = {
  "start-light": start,
  "start-dark": start,
  "removal-refused-light": refused("opened"),
  "removal-refused-dark": refused("opened"),
  "removal-refused-smallest-light": refused("smallest"),
  "removal-refused-smallest-dark": refused("smallest"),
};
