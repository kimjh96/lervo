// How an opening's motion plays in the real window (ADE motion, "Coming and going" and "Overlays";
// pli_ca7c1d62). An opening's clock is the animation's: each frame shows the animation at its
// current time, so the steps between frames say whether the window showed the whole motion or
// skipped part of it while a slow frame was drawn. The scenario opens the project list and the Add
// Project menu, which is the shared popover, cold and again, and reports each opening's steps.

import { nextPaint, type Report, rounded, startScreen, waitFor } from "./page";

/** The keyframes an opening plays: content fades in, and glass rises. */
const OPENINGS = new Set(["lervo-appear", "lervo-glass-open"]);
/** How long an opening is watched after its first frame: longer than `motion.duration.enter`. */
const WATCH_MS = 400;
const SETTLE_FRAMES = 20;
/** The project list's last row, which opens the Add Project menu (`projects.add`). */
const ADD_PROJECT = "Add Project";

/** One frame of an opening: when it was drawn, and the opening's time in it, if it had begun. */
interface Frame {
  at: number;
  time: number | null;
}

function openingOf(surface: Element): Animation | null {
  for (const animation of surface.getAnimations({ subtree: true }))
    if (animation instanceof CSSAnimation && OPENINGS.has(animation.animationName))
      return animation;
  return null;
}

/**
 * The first element in what `nodes` add, if any: the surface the press opened, whether a presence
 * layer or a glass surface portalled on its own, as the popover menu is. A surface that plays no
 * opening shows at once, so the scenario reports it rather than waiting for a motion that never plays.
 */
function addedSurface(nodes: NodeList): Element | null {
  for (const node of nodes) if (node instanceof Element) return node;
  return null;
}

async function settle(): Promise<void> {
  for (let frame = 0; frame < SETTLE_FRAMES; frame += 1) await nextPaint();
}

/**
 * Runs `open` and records, frame by frame, the opening of the first surface it adds. The largest step
 * between two frames' opening times is how much of the motion one frame skipped; at 60 Hz a whole
 * motion steps by about 17 ms.
 */
async function opening(name: string, open: () => void): Promise<Report> {
  await settle();
  let surface: Element | null = null;
  let addedAt = Number.NaN;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (surface !== null) return;
      surface = addedSurface(record.addedNodes);
      if (surface !== null) addedAt = performance.now();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const openedAt = performance.now();
  open();
  const frames: Frame[] = [];
  let enters = false;
  const deadline = openedAt + 5000;
  while (performance.now() < deadline) {
    const at = await nextPaint();
    const added: Element | null = surface;
    if (added === null) continue;
    const time = openingOf(added)?.currentTime ?? null;
    if (time !== null) enters = true;
    frames.push({ at, time: time === null ? null : Number(time) });
    const first = frames[0];
    if (first !== undefined && at - first.at > WATCH_MS) break;
  }
  observer.disconnect();
  const first = frames[0];
  if (first === undefined) return { [`${name}Error`]: "nothing_added" };
  let largestStep = 0;
  let previous: Frame | null = null;
  for (const frame of frames) {
    if (frame.time !== null)
      largestStep = Math.max(largestStep, frame.time - (previous?.time ?? 0));
    previous = frame;
  }
  return {
    [`${name}Enters`]: enters,
    [`${name}AddedMs`]: rounded(addedAt - openedAt),
    [`${name}FirstFrameMs`]: rounded((frames[1]?.at ?? Number.NaN) - first.at),
    [`${name}LargestStepMs`]: rounded(largestStep),
    [`${name}Frames`]: frames
      .slice(0, 12)
      .map(
        (frame) =>
          `${rounded(frame.at - first.at)}:${frame.time === null ? "-" : rounded(frame.time)}`,
      )
      .join(" "),
  };
}

const press = (element: HTMLElement) => () => element.click();

/** Opens the project list and the Add Project menu in `theme`, cold and again. */
export async function openings(theme: "light" | "dark"): Promise<Report> {
  document.documentElement.dataset.theme = theme;
  await startScreen();
  const row = await waitFor(() =>
    document.querySelector<HTMLElement>("nav section [aria-expanded]"),
  );
  // Escape closes the menu and, bubbling on, the list too, so each opening first puts the list in
  // the state it needs and finds the row it presses anew.
  const listOpen = async (open: boolean) => {
    if ((row.getAttribute("aria-expanded") === "true") !== open) row.click();
    await settle();
  };
  const add = () =>
    waitFor(
      () =>
        [...document.querySelectorAll<HTMLElement>("nav section button")].find(
          (button) => button.textContent === ADD_PROJECT,
        ) ?? null,
    );
  const escape = async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();
  };
  const list = await opening("listCold", press(row));
  const menu = await opening("menuCold", press(await add()));
  await escape();
  await listOpen(true);
  const menuAgain = await opening("menuWarm", press(await add()));
  await escape();
  await listOpen(false);
  const listAgain = await opening("listWarm", press(row));
  const report: Report = { theme, ...list, ...menu, ...menuAgain, ...listAgain };
  // The largest step of every opening; an opening that was not measured leaves none to judge.
  const names = ["listCold", "menuCold", "menuWarm", "listWarm"];
  const steps = names.flatMap((name) => {
    const step = report[`${name}LargestStepMs`];
    return typeof step === "number" ? [step] : [];
  });
  if (steps.length === names.length) report.largestStepMs = Math.max(...steps);
  return report;
}
