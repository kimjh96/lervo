// A reader moving up through the long conversation's earlier pages in the real window and back
// down through its later ones (ADE motion, "Following the stream"; pli_8ba71878, pli_39f42f88):
// with a slow wheel and a quick one, or with Page Up and Page Down. The headless check
// (`scripts/layout-earlier.mjs`) turns the wheel over a scripted page source; these scenes read the
// same in the release shell's own webview, while the scripted core's 100,000-item conversation
// lands its earlier pages above the reader and the later pages the window let go below them. Given
// a room's title, they read that conversation of the app's own session host instead, by scrolling
// only, so they never write into it.

import { LOG, openWorkspace, quantile, type Report, rounded, shownProject, waitFor } from "./page";
import { ALERT, fromStart, pageOf, type Read, read, strayCount } from "./reading";
import { countReplaced, type Replaced } from "./replaced";
import { countWrites } from "./writes";

/** The scripted core's workspace over its 100,000 seeded items. */
export const HISTORY = "Design the desktop app";
/** Past the view's crossing from the start screen and the list's placing at its end. */
export const SETTLE_MS = 1_000;
/** How far one step of a quick wheel scrolls. */
const STEP_PX = 60;
/** How far one step of a slow wheel scrolls, a trackpad drawn gently. */
const SLOW_STEP_PX = 4;
/** The steps of a slow wheel, at each end of the quick read up and back down. */
const SLOW_STEPS = 300;
/**
 * The quick steps each way: far enough up that the window lets go of later pages, so the read back
 * down has them land below the reader, and within the harness's report wait.
 */
const STEPS = 3_000;
/** The pages read each way with the page keys: far enough up that later pages are let go. */
const PAGES = 120;
/** The frames a reader rests on each page before the next press, as the headless check does. */
const PAGE_REST_FRAMES = 11;
/** The strays a report names one by one, an even share from each read; the count covers them all. */
const NAMED_STRAYS = 40;

/**
 * Opens the conversation titled `title` in `theme`, in `project` when one is named, and waits until
 * its list is placed at the live end. A room that opened under another project refuses, so a report
 * never reads one project's room as another's.
 */
export async function openHistory(
  theme: "light" | "dark",
  title = HISTORY,
  project?: string,
): Promise<HTMLElement> {
  document.documentElement.dataset.theme = theme;
  await openWorkspace(title, project);
  const log = await waitFor(() => document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`));
  if (project !== undefined && shownProject() !== project)
    throw new Error("measure_room_other_project");
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  return log;
}

/** The marks the conversation leaves at each step of opening it, a reopen's steps included. */
const OPEN_MARK = "lervo:conversation-";

/**
 * When the conversation passed each step of opening, read as `step@ms` from the page's start, and
 * when the reads ended: a step missing before a failure names the request that ran out.
 */
function openSteps(): string {
  return performance
    .getEntriesByType("mark")
    .filter((mark) => mark.name.startsWith(OPEN_MARK))
    .map((mark) => `${mark.name.slice(OPEN_MARK.length)}@${String(rounded(mark.startTime))}`)
    .join(" ");
}

/** What a scene's reads found together: their steps, strays, writes, replacements, and frames. */
export function readsReport(reads: readonly Read[], replaced?: Replaced): Report {
  const frames = reads.flatMap((found) => found.frames);
  return {
    project: shownProject(),
    openSteps: openSteps(),
    readsEndedMs: rounded(performance.now()),
    // What the window says failed when the reads end, its code included, or none.
    alerts:
      Array.from(document.querySelectorAll(ALERT), (alert) => alert.textContent.trim()).join(
        "; ",
      ) || "none",
    // The read and step at which each alert first showed, so a stray can be matched to it.
    alertsAt:
      reads
        .flatMap((found, index) =>
          found.alertStep === null ? [] : [`read ${String(index)} step ${String(found.alertStep)}`],
        )
        .join("; ") || "none",
    anchoring: CSS.supports("overflow-anchor", "auto"),
    pastEndMaxPx: rounded(Math.max(0, ...reads.map((found) => found.pastEndMaxPx))),
    pastEndSteps: reads.reduce((sum, found) => sum + found.pastEndSteps, 0),
    pastZeroMaxPx: rounded(Math.max(0, ...reads.map((found) => found.pastZeroMaxPx))),
    steps: reads.reduce((sum, found) => sum + found.steps, 0),
    readSteps: reads.reduce((sum, found) => sum + found.readSteps, 0),
    strayCount: strayCount(...reads),
    strayMaxPx: rounded(Math.max(0, ...reads.map((found) => found.maxPx))),
    // Strays whose row the list removed: how far they went is unknown, not zero.
    strayLetGoCount: reads.reduce((sum, found) => sum + found.letGo, 0),
    listWrites: reads.reduce((sum, found) => sum + found.writes, 0),
    // The writes over the reader's moving scroll, apart from those at their rests.
    movingWrites: reads.reduce((sum, found) => sum + found.movingWrites, 0),
    movingNamed: reads.flatMap((found) => found.movingNamed).join("; ") || "none",
    strays: reads
      .flatMap((found) => found.named.slice(0, Math.ceil(NAMED_STRAYS / reads.length)))
      .join("; "),
    // Elements the list drew again from nothing in rows that stayed in view (pli_a6c47ffe); a
    // scene that did not listen for them reports them as unknown, not 0.
    replacedInView: replaced?.count() ?? "unknown",
    replacedNamed: replaced === undefined ? "unknown" : replaced.named().join("; ") || "none",
    frameP95Ms: rounded(quantile(frames, 0.95)),
    frameMaxMs: rounded(Math.max(...frames)),
  };
}

/**
 * Opens the long conversation in `theme`, reads it up through its earlier pages, a slow wheel and
 * then a quick one, and back down through the later pages the window let go, a slow wheel and then
 * a quick one. Each read counts the steps whose held row moved by anything but the scroll.
 */
export async function earlierPages(
  theme: "light" | "dark",
  title = HISTORY,
  project?: string,
): Promise<Report> {
  const log = await openHistory(theme, title, project);
  const writes = countWrites(log);
  const replaced = countReplaced(log);
  const slowUp = await read(log, writes, "slow up", [-SLOW_STEP_PX], SLOW_STEPS);
  const up = await read(log, writes, "up", [-STEP_PX], STEPS);
  const slowDown = await read(log, writes, "slow down", [SLOW_STEP_PX], SLOW_STEPS);
  const down = await read(log, writes, "down", [STEP_PX], STEPS);
  writes.stop();
  replaced.stop();
  return {
    theme,
    workspace: title,
    ...readsReport([slowUp, up, slowDown, down], replaced),
    landings: up.landings,
    landingsDown: slowDown.landings + down.landings,
    fromStart: rounded(fromStart(log)),
    slowStrayCount: strayCount(slowUp, slowDown),
    downStrayCount: strayCount(slowDown, down),
  };
}

/**
 * Opens the long conversation in `theme` and pages it up with Page Up, resting on each page, then
 * back down with Page Down through the later pages the window let go. A row the reader rests on
 * holds still while a page lands above or below it.
 */
export async function pageKeys(
  theme: "light" | "dark",
  title = HISTORY,
  project?: string,
): Promise<Report> {
  const log = await openHistory(theme, title, project);
  const page = pageOf(log);
  const rest = Array.from({ length: PAGE_REST_FRAMES }, () => 0);
  const writes = countWrites(log);
  const replaced = countReplaced(log);
  const steps = PAGES * (1 + PAGE_REST_FRAMES);
  const up = await read(log, writes, "page up", [-page, ...rest], steps, "page key");
  const down = await read(log, writes, "page down", [page, ...rest], steps, "page key");
  writes.stop();
  replaced.stop();
  return {
    theme,
    workspace: title,
    ...readsReport([up, down], replaced),
    pagePx: rounded(page),
    landings: up.landings,
    landingsDown: down.landings,
    downStrayCount: strayCount(down),
  };
}
