// What the interface harness's scenarios share (ADE performance, "Measurement"): waiting for
// frames and elements, opening a workspace from the list, and typing into the reply card through the
// DOM, as a person would.

import { isMac } from "../environment";

/** What one scenario measured: milliseconds unless the name says otherwise. */
export type Report = Record<string, number | boolean | string>;

export const LOG = '[role="log"]';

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

/** The keys a room is looked for under: none for the selected project, then `⌘1` to `⌘9`. */
const PROJECT_KEYS = ["", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
/** How long a project's list is given to show the row before the next project is tried. */
const PROJECT_WAIT_MS = 5_000;

/**
 * Opens the workspace whose row reads `title` in the workspace list. A row the selected project
 * does not list is looked for in each project `⌘1` to `⌘9` selects, as a person switches projects:
 * the window's own storage may select another project than the one that holds the room.
 */
export async function openWorkspace(title: string): Promise<void> {
  const rowOf = () =>
    [...document.querySelectorAll<HTMLButtonElement>("nav button")].find((button) =>
      (button.textContent ?? "").includes(title),
    ) ?? null;
  await waitFor(() => document.querySelector("nav button"));
  for (const key of PROJECT_KEYS) {
    if (key !== "")
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key, metaKey: isMac, ctrlKey: !isMac, bubbles: true }),
      );
    const row = await waitFor(rowOf, PROJECT_WAIT_MS).catch((error: unknown) => {
      if (error instanceof Error && error.message === WAIT_TIMEOUT) return null;
      throw error;
    });
    if (row !== null) return row.click();
  }
  throw new Error("measure_workspace_not_listed");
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
