// How an opening's motion plays in the real window (ADE motion, "Coming and going" and "Overlays";
// pli_ca7c1d62). An opening plays motions on their own clocks: each frame shows each motion at its
// current time, so the steps between frames say whether the window showed the whole motion or
// skipped part of it while a slow frame was drawn. The scenario opens the project list and the Add
// Project menu, which is the shared popover, cold and again, and reports each opening's steps.

import { largestOfAll, largestOfMotions, largestStep, type OpeningFrame } from "./opening-steps";
import { nextPaint, type Report, rounded, startScreen, waitFor } from "./page";

/** How long an opening is watched after its first frame: longer than `motion.duration.enter`. */
const WATCH_MS = 400;
const SETTLE_FRAMES = 20;
/** The project list's last row, which opens the Add Project menu (`projects.add`). */
const ADD_PROJECT = "Add Project";
const OPENINGS = ["listCold", "menuCold", "menuWarm", "listWarm"];

/**
 * The motions an added element plays: every animation in its subtree that ends, whatever plays it
 * (a CSS keyframe, a transition, or the Web Animations API) and whatever its name; a loop such as
 * a spinner never ends and is not an opening.
 */
function motionsOf(element: Element): Animation[] {
  return element.getAnimations({ subtree: true }).filter((animation) => {
    const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
    return Number.isFinite(end) && end > 0;
  });
}

/** Whether `motions` already follows the CSS animation an `animationend` event names. */
function follows(motions: Iterable<Animation>, event: AnimationEvent): boolean {
  for (const animation of motions)
    if (
      animation instanceof CSSAnimation &&
      animation.animationName === event.animationName &&
      animation.effect instanceof KeyframeEffect &&
      animation.effect.target === event.target
    )
      return true;
  return false;
}

async function settle(): Promise<void> {
  for (let frame = 0; frame < SETTLE_FRAMES; frame += 1) await nextPaint();
}

/**
 * Runs `open` and records, frame by frame, every motion among the elements it adds, each against
 * its own clock: a short motion added first, such as a live region's fade, ends and stops its
 * clock, so it never stands for the surface. The largest step between two frames of one motion is
 * how much of it a frame skipped; at 60 Hz a whole motion steps by about 17 ms. A CSS animation
 * that ended before any frame showed it skipped its whole length. An opening that showed no motion
 * is reported as not measured, never as a step of nothing.
 */
async function opening(name: string, open: () => void): Promise<Report> {
  await settle();
  const added: Element[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) if (node instanceof Element) added.push(node);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const motions = new Map<Animation, OpeningFrame[]>();
  const unseen: OpeningFrame[][] = [];
  const ended = (event: AnimationEvent) => {
    const target = event.target;
    if (!(target instanceof Node) || !added.some((element) => element.contains(target))) return;
    if (!follows(motions.keys(), event))
      unseen.push([{ at: performance.now(), time: event.elapsedTime * 1000 }]);
  };
  document.addEventListener("animationend", ended, true);
  const openedAt = performance.now();
  open();
  const drawn: number[] = [];
  const deadline = openedAt + 5000;
  while (performance.now() < deadline) {
    const at = await nextPaint();
    if (added.length === 0) continue;
    drawn.push(at);
    for (const element of added)
      for (const animation of motionsOf(element))
        if (!motions.has(animation)) motions.set(animation, []);
    for (const [animation, frames] of motions) {
      const time = animation.currentTime;
      frames.push({ at, time: time === null ? null : Number(time) });
    }
    if (at - (drawn[0] ?? at) > WATCH_MS) break;
  }
  observer.disconnect();
  document.removeEventListener("animationend", ended, true);
  const first = drawn[0];
  if (first === undefined) return { [`${name}Error`]: "nothing_added" };
  const tracks = [...motions.values(), ...unseen];
  const step = largestOfMotions(tracks);
  // The frames of the motion that stepped furthest, which is the one the verdict judges.
  const shown = tracks.find((frames) => step !== null && largestStep(frames) === step) ?? [];
  return {
    ...(step === null
      ? { [`${name}Error`]: "no_opening" }
      : { [`${name}LargestStepMs`]: rounded(step) }),
    [`${name}Motions`]: tracks.length,
    // From the press to the first frame that showed what it added.
    [`${name}FirstFrameMs`]: rounded(first - openedAt),
    [`${name}Frames`]: shown
      .slice(0, 12)
      .map(
        (frame) =>
          `${rounded(frame.at - first)}:${frame.time === null ? "-" : rounded(frame.time)}`,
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
