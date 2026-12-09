// How an opening's motion plays in the real window (ADE motion, "Coming and going" and "Overlays";
// pli_ca7c1d62). An opening's clock is the animation's: each frame shows the animation at its
// current time, so the steps between frames say whether the window showed the whole motion or
// skipped part of it while a slow frame was drawn. The scenario opens the project list and the Add
// Project menu, which is the shared popover, cold and again, and reports each opening's steps.

import { largestOfAll, largestStep, type OpeningFrame } from "./opening-steps";
import { nextPaint, type Report, rounded, startScreen, waitFor } from "./page";

/** How long an opening is watched after its first frame: longer than `motion.duration.enter`. */
const WATCH_MS = 400;
const SETTLE_FRAMES = 20;
/** The project list's last row, which opens the Add Project menu (`projects.add`). */
const ADD_PROJECT = "Add Project";
const OPENINGS = ["listCold", "menuCold", "menuWarm", "listWarm"];

/**
 * The motion an added element opens with: the first animation in its subtree that ends, whatever
 * plays it (a CSS keyframe or the Web Animations API) and whatever its name, so a renamed keyframe
 * is still watched; a loop such as a spinner never ends and is not an opening.
 */
function openingOf(element: Element): Animation | null {
  for (const animation of element.getAnimations({ subtree: true })) {
    const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
    if (Number.isFinite(end) && end > 0) return animation;
  }
  return null;
}

async function settle(): Promise<void> {
  for (let frame = 0; frame < SETTLE_FRAMES; frame += 1) await nextPaint();
}

/**
 * Runs `open` and records, frame by frame, the first opening among the elements it adds, in the
 * order they were added: a live region or another still element added first does not stand for
 * the surface. The largest step between two frames' opening times is how much of the motion one
 * frame skipped; at 60 Hz a whole motion steps by about 17 ms. An opening that showed no motion is
 * reported as not measured, never as a step of nothing.
 */
async function opening(name: string, open: () => void): Promise<Report> {
  await settle();
  const added: Element[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) if (node instanceof Element) added.push(node);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const openedAt = performance.now();
  open();
  const frames: OpeningFrame[] = [];
  let motion: Animation | null = null;
  const deadline = openedAt + 5000;
  while (performance.now() < deadline) {
    const at = await nextPaint();
    if (added.length === 0) continue;
    for (const element of added) motion ??= openingOf(element);
    const time = motion?.currentTime ?? null;
    frames.push({ at, time: time === null ? null : Number(time) });
    const first = frames[0];
    if (first !== undefined && at - first.at > WATCH_MS) break;
  }
  observer.disconnect();
  const first = frames[0];
  if (first === undefined) return { [`${name}Error`]: "nothing_added" };
  const step = largestStep(frames);
  return {
    ...(step === null
      ? { [`${name}Error`]: "no_opening" }
      : { [`${name}LargestStepMs`]: rounded(step) }),
    // From the press to the first frame that showed what it added.
    [`${name}FirstFrameMs`]: rounded(first.at - openedAt),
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
  // The largest step of every opening; one opening that was not measured leaves none to judge,
  // and the scenario names it as a problem.
  const steps = OPENINGS.map((name) => {
    const step = report[`${name}LargestStepMs`];
    return typeof step === "number" ? step : null;
  });
  const largest = largestOfAll(steps);
  if (largest !== null) report.largestStepMs = largest;
  const missed = OPENINGS.filter((_, index) => steps[index] === null);
  if (missed.length > 0) report.problems = `${missed.join(", ")} not measured`;
  return report;
}
