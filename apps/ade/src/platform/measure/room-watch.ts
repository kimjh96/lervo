// A reader resting a few pages above the live end of a room of the app's own session host while
// its agents work (ADE motion, "Following the stream"; pli_e8a9c1f4). The scene never types or
// sends: whatever streams below the reader, and whatever the sidebar shows meanwhile, comes from
// the room as it is. The row the reader rests on holds still while the room grows below it, and the
// log keeps its place in the window while the sidebar's lines and its +N change.

import { openHistory, readsReport } from "./earlier";
import { nextPaint, type Report, rounded } from "./page";
import { fromEndOf, pageOf, read, strayCount } from "./reading";
import { countWrites } from "./writes";

/** The pages the reader moves up from the live end with Page Up before resting. */
const PAGES_UP = 2;
/** The frames the reader rests: about three minutes at 60 frames a second. */
const REST_FRAMES = 10_800;

/** Where the log stands across the window, which only the sidebar's width could move. */
interface Box {
  left: number;
  width: number;
}

const boxOf = (log: HTMLElement): Box => {
  const box = log.getBoundingClientRect();
  return { left: box.left, width: box.width };
};

/** Counts, each painted frame until `stop`, the frames in which the log moved across the window. */
function watchBox(log: HTMLElement): { stop: () => { moves: number; maxPx: number } } {
  const start = boxOf(log);
  let moves = 0;
  let maxPx = 0;
  let watching = true;
  void (async () => {
    while (watching) {
      await nextPaint();
      const now = boxOf(log);
      const moved = Math.max(Math.abs(now.left - start.left), Math.abs(now.width - start.width));
      if (moved >= 1) moves += 1;
      maxPx = Math.max(maxPx, moved);
    }
  })();
  return {
    stop: () => {
      watching = false;
      return { moves, maxPx: rounded(maxPx) };
    },
  };
}

/** Counts the sidebar's changes until `stop`: its rows, lines, and footer as the room's work moves. */
function watchSidebar(): { stop: () => number | null } {
  const sidebar = document.querySelector("nav")?.parentElement ?? null;
  if (sidebar === null) return { stop: () => null };
  let changes = 0;
  const observer = new MutationObserver((records) => (changes += records.length));
  observer.observe(sidebar, { childList: true, characterData: true, subtree: true });
  return {
    stop: () => {
      observer.disconnect();
      return changes;
    },
  };
}

/**
 * Opens the room titled `title` in `theme`, pages up from the live end, and rests there while the
 * room's agents stream below. A rest that saw the room grow by nothing checked nothing.
 */
export async function roomWatch(
  theme: "light" | "dark",
  title: string,
  project: string,
): Promise<Report> {
  const log = await openHistory(theme, title, project);
  const writes = countWrites(log);
  const up = await read(log, writes, "page up", [-pageOf(log)], PAGES_UP, "page key");
  const box = watchBox(log);
  const sidebar = watchSidebar();
  const restStarted = log.scrollHeight;
  const rest = await read(log, writes, "rest", [0], REST_FRAMES);
  const grewPx = log.scrollHeight - restStarted;
  const sidebarChanges = sidebar.stop();
  const moved = box.stop();
  writes.stop();
  return {
    theme,
    workspace: title,
    ...readsReport([up, rest]),
    restStrayCount: strayCount(rest),
    restWrites: rest.writes,
    restLandings: rest.landings,
    grewPx: rounded(grewPx),
    offEndPx: rounded(fromEndOf(log)),
    logBoxMoves: moved.moves,
    logBoxMaxPx: moved.maxPx,
    // Unknown, not zero, when the window had no sidebar to watch.
    sidebarChanges: sidebarChanges ?? "unknown",
  };
}
