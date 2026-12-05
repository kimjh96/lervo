// The long conversation's layout in the real window (ADE performance, "Measurement"). ADE 0.22.1
// grew a long conversation's log to its whole height on 2026-12-05, which pushed the header and
// the reply card out of the window and stopped the list from scrolling. The headless check
// (`scripts/check-main-area.mjs`) guards it on every pull request; this scenario reads the same in
// the release shell's own webview, over the scripted core's 100,000-item conversation.

import { LOG, nextPaint, openWorkspace, replyField, type Report, type, waitFor } from "./page";

/** The scripted core's workspace over its 100,000 seeded items. */
const HISTORY = "Design the desktop app";
/** Past the view's crossing from the start screen and the list's placing at its end. */
const SETTLE_MS = 1_000;
const TYPED = "Ship it";

/** Where an element stands in the window, and whether the pointer reaches its center. */
function placeOf(element: Element) {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return {
    top: Math.round(box.top),
    bottom: Math.round(box.bottom),
    reached: hit !== null && (hit === element || element.contains(hit)),
  };
}

/**
 * Opens the long conversation in `theme` and reads whether the header stands at the window's top,
 * the log stays inside the window and scrolls, and the reply card stands inside the window and
 * takes typing. Each miss is named in `problems`, and `problems` is empty when all hold.
 */
export async function longConversation(theme: "light" | "dark"): Promise<Report> {
  document.documentElement.dataset.theme = theme;
  await openWorkspace(HISTORY);
  const field = await replyField();
  const log = await waitFor(() => document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`));
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const header = await waitFor(() => document.querySelector("main header"));
  const height = innerHeight;
  const places = { header: placeOf(header), log: placeOf(log), field: placeOf(field) };
  const problems: string[] = [];
  for (const [part, place] of Object.entries(places)) {
    if (place.top < 0 || place.bottom > height)
      problems.push(`${part} at ${place.top}..${place.bottom} in ${height}`);
    if (!place.reached) problems.push(`${part} covered`);
  }
  if (places.header.top !== 0) problems.push(`header ${places.header.top} px down`);
  const main = document.querySelector("main")?.scrollTop ?? 0;
  if (main !== 0) problems.push(`main area scrolled ${main} px`);
  const before = log.scrollTop;
  log.scrollTop = before - 1200;
  await nextPaint();
  const scrolled = log.scrollTop < before;
  if (!scrolled) problems.push(`log stays at ${before} px`);
  field.focus();
  await type(field, TYPED);
  const typed = field.value === TYPED && document.activeElement === field;
  if (!typed) problems.push("reply card took no typing");
  return {
    theme,
    windowHeight: height,
    headerTop: places.header.top,
    logTop: places.log.top,
    logBottom: places.log.bottom,
    logScrollHeight: log.scrollHeight,
    logClientHeight: log.clientHeight,
    fieldTop: places.field.top,
    fieldBottom: places.field.bottom,
    mainScrollTop: main,
    scrolled,
    typed,
    problemCount: problems.length,
    problems: problems.join("; "),
  };
}
