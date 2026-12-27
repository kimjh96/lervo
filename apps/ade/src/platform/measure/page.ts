// What the interface harness's scenarios share (ADE performance, "Measurement"): waiting for
// frames and elements, opening a workspace from the list, and typing into the reply card through the
// DOM, as a person would.

import { isMac } from "../environment";
import { NEW_WORK_KEY } from "../keyboard";
import { words } from "./words";

/** What one scenario measured: milliseconds unless the name says otherwise. */
export type Report = Record<string, number | boolean | string>;

export const LOG = '[role="log"]';

/** A workspace of the scripted core: its title, and the project whose list holds it. */
export interface ScriptedRoom {
  readonly title: string;
  readonly project?: string;
}

/** The scripted core's workspace over its 100,000 seeded items. */
export const HISTORY = "Design the desktop app";
/** The project a scene turns to, and its place in the switcher. */
export const ANOTHER_PROJECT = { name: "shiflo", key: "2" };
/** The workspace whose log holds what happened to an agent's turn. */
export const STREAM: ScriptedRoom = { title: "Stream a long reply" };
/** The workspace whose log holds what a room could not do. */
export const DEPLOY: ScriptedRoom = {
  title: "Tidy the deploy checks",
  project: ANOTHER_PROJECT.name,
};

/**
 * The time of the next frame. Its animation callbacks run right before it paints, so a change
 * made earlier is on screen at this time, give or take the compositor.
 */
export function nextPaint(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

const WAIT_TIMEOUT = "measure_wait_timeout";

/** Resolves once `found` returns an element, checking once per frame, or rejects at `limitMs`. */
export async function waitFor<T>(found: () => T | null, limitMs = 15_000): Promise<T> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const value = found();
    if (value !== null) return value;
    if (performance.now() > deadline) throw new Error(WAIT_TIMEOUT);
    await nextPaint();
  }
}

export function quantile(samples: readonly number[], q: number): number {
  if (samples.length === 0) return Number.NaN;
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN;
}

export function rounded(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The start screen, once the launch view has left: the frame's navigation is on screen. */
export async function startScreen(): Promise<number> {
  await waitFor(() => document.querySelector("nav"));
  return nextPaint();
}

/** The window as it opens, or at its smallest. */
export type WindowSize = "opened" | "smallest";

/** The start screen in a window of `size`. */
export async function startScreenIn(size: WindowSize): Promise<void> {
  await startScreen();
  if (size === "smallest") {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("measure_smallest");
  }
}

/** Longer than any motion, so what is read has come to rest. */
const REST_MS = 1_000;
export const atRest = () => new Promise((resolve) => setTimeout(resolve, REST_MS));

/** An element's edges in the window, as `left-right/top-bottom`. */
export function edges(element: Element | null | undefined): string {
  if (element === null || element === undefined) return "absent";
  const box = element.getBoundingClientRect();
  return `${rounded(box.left)}-${rounded(box.right)}/${rounded(box.top)}-${rounded(box.bottom)}`;
}

/** Turns to the scripted core's second project with its own shortcut. */
export async function turnToAnotherProject(): Promise<void> {
  pressCommand(ANOTHER_PROJECT.key);
  await waitFor(() => (shownProject() === ANOTHER_PROJECT.name ? true : null));
}

/**
 * The switcher row's accessible name after the selected project's name, so a scene reads the
 * selected project the way a screen reader does.
 */
const switchProject = () => words("projects.current", { name: "" });

/** The switcher's row, once it names the selected project. */
export const switcher = () =>
  document.querySelector<HTMLElement>(`[aria-label$="${switchProject()}"]`);

/** The project the switcher shows as selected, or "unknown" before it shows one. */
export function shownProject(): string {
  const label = switcher()?.getAttribute("aria-label");
  return label === null || label === undefined
    ? "unknown"
    : label.slice(0, -switchProject().length);
}

/** Presses `⌘key` (`Ctrl+key` elsewhere) in the window, as a person does. */
export function pressCommand(key: string): void {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key, metaKey: isMac, ctrlKey: !isMac, bubbles: true }),
  );
}

/** Turns to a new start card with the app's own shortcut for new work. */
export const turnToNewWork = () => pressCommand(NEW_WORK_KEY);

/** The keys a room is looked for under: none for the selected project, then `⌘1` to `⌘9`. */
const PROJECT_KEYS = ["", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
/** How long a project's list is given to show the row before the next project is tried. */
const PROJECT_WAIT_MS = 5_000;
/**
 * How long the window is given to open its projects, which it reads from the host: under a busy host
 * that took 30 s in the real window (r38), and more than the ten tries' 50 s in another.
 */
const PROJECTS_OPEN_MS = 180_000;

/** Waits for `find` until `ms` passes, then answers null; any other failure rejects. */
function within<T>(find: () => T | null, ms: number): Promise<T | null> {
  return waitFor(find, ms).catch((error: unknown) => {
    if (error instanceof Error && error.message === WAIT_TIMEOUT) return null;
    throw error;
  });
}

/**
 * Opens the workspace whose row reads `title` in the workspace list. A row the selected project
 * does not list is looked for in each project `⌘1` to `⌘9` selects, as a person switches projects:
 * the window's own storage may select another project than the one that holds the room. Given a
 * `project`, only that project's list counts: two projects can each hold a room of one title, as the
 * lervo and kimjh96-github-io team rooms both read "제품 개발" (pli_77110321). A room no project lists
 * fails naming the project the switcher showed after each key, so a key that switched nothing shows.
 * The tries start once the switcher shows a project, since the sidebar's footer can hold a button
 * (Restart) while it still reads "Opening the projects"; a window whose projects never open fails
 * naming that instead.
 */
export async function openWorkspace(title: string, project?: string): Promise<void> {
  const rowOf = () =>
    [...document.querySelectorAll<HTMLButtonElement>("nav button")].find((button) =>
      (button.textContent ?? "").includes(title),
    ) ?? null;
  const asked = performance.now();
  if ((await within(() => (shownProject() === "unknown" ? null : true), PROJECTS_OPEN_MS)) === null)
    throw new Error(`measure_projects_not_opened: ${Math.round(performance.now() - asked)}ms`);
  const seen: string[] = [];
  for (const key of PROJECT_KEYS) {
    if (key !== "") pressCommand(key);
    const shown =
      project === undefined ||
      (await within(() => (shownProject() === project ? true : null), PROJECT_WAIT_MS)) !== null;
    seen.push(`${key === "" ? "start" : key}=${shownProject()}`);
    if (!shown) continue;
    const row = await within(rowOf, PROJECT_WAIT_MS);
    if (row !== null) return row.click();
  }
  throw new Error(`measure_workspace_not_listed: ${seen.join(" ")}`);
}

/**
 * The opened conversation's reply field. The conversation is a lazy chunk, so the start screen's
 * card can still be the only field right after the click; the reply card counts once the
 * conversation's log is on the page and the start screen's card has left.
 */
export function replyField(): Promise<HTMLTextAreaElement> {
  return waitFor(() => {
    const fields = document.querySelectorAll<HTMLTextAreaElement>("main textarea");
    return document.querySelector(LOG) !== null && fields.length === 1 ? (fields[0] ?? null) : null;
  });
}

/**
 * Types `text` into the focused input card the way React reads it, then waits for its paint.
 * `workMs` is the interface's own work: React flushes an input event's update in a microtask
 * queued during the dispatch, which runs before this function continues.
 */
export async function type(
  field: HTMLTextAreaElement,
  text: string,
): Promise<{ echoMs: number; workMs: number }> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  const started = performance.now();
  setter?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await Promise.resolve();
  const worked = performance.now();
  const painted = await nextPaint();
  return { echoMs: painted - started, workMs: worked - started };
}
