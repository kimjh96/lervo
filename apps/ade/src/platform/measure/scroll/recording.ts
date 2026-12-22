// What a scroll scene records beside the captured frames: which part of the scene ran when, the
// wheel it sent, and, for each frame, where the page laid out what a strip cannot show. Times are
// Unix milliseconds, the capture's clock.

import { LOG } from "../page";
import { markRows } from "./strips";

/**
 * What the rows owe in a part. `end`: a row that was there only ever moves up, since what arrives
 * is under it. `still`: no row moves. `wheel`: the rows move by the wheel and nothing else.
 * `arrive`: the view goes to its end and stays. `opened`: the first rows shown are already at the
 * end. `shown`: nothing on screen goes away or moves. `value`: the movement is written down against
 * a documented limit.
 */
export type Owes = "end" | "still" | "wheel" | "arrive" | "opened" | "shown" | "value";

export interface Part {
  /** The scene's number in the owner's list (pli_9713a311). */
  readonly scene: number;
  readonly part: string;
  readonly owes: Owes;
  readonly from: number;
  readonly to: number;
  /** The strip of the one row the part is about, when it is about one. */
  readonly row?: number;
  /** What the page saw when the part ended. */
  readonly saw?: Readonly<Record<string, number | string | boolean>>;
}

/** One frame's layout, in the order of `SAMPLE_FIELDS`. */
type Sample = readonly number[];
const SAMPLE_FIELDS = [
  "at",
  "scrollTop",
  "scrollHeight",
  "logTop",
  "logBottom",
  "dockTop",
  "lastBottom",
  "jumpOpacity",
  "jumpOffCenter",
  "openingOpacity",
  "rows",
  "listOpacity",
  "leaving",
] as const;

const JUMP = "Jump to latest";
const OPENING = "Opening the conversation";

export const epoch = () => performance.timeOrigin + performance.now();
const tenth = (value: number) => Math.round(value * 10) / 10;
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const log = () => document.querySelector<HTMLElement>(LOG);
/** The dock floats over the log's end, as the log's next sibling. */
const dock = () => log()?.nextElementSibling ?? null;
export const jumpButton = () =>
  [...(dock()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent === JUMP,
  ) ?? null;
/** The reply card: the lowest of the dock's own children. */
const card = () => dock()?.lastElementChild ?? null;
/** The mounted rows that take space, from the first to the last. */
export const rows = () =>
  [...(log()?.querySelectorAll<HTMLElement>("[data-index]") ?? [])].filter(
    (row) => row.offsetHeight > 0,
  );

/** The opacity an element is painted with, its ancestors' included. */
function opacity(element: Element | null): number {
  let shown = element === null ? 0 : 1;
  for (let at = element; at !== null; at = at.parentElement)
    shown *= Number(getComputedStyle(at).opacity);
  return shown;
}

/** The innermost element that shows the opening words, outside a leaving view's still copy. */
const openingWords = () =>
  [...document.querySelectorAll('main [role="status"], main [role="status"] *')].findLast(
    (element) =>
      element.textContent === OPENING && element.closest("[inert] [role='log']") === null,
  ) ?? null;
/** Still copies of a conversation that leave, lying over the one that arrives. */
const leavingLists = () => document.querySelectorAll(`[inert] ${LOG}`).length;

function sample(): Sample {
  const view = log();
  const box = view?.getBoundingClientRect();
  const mounted = rows();
  const jump = jumpButton();
  const jumpBox = jump?.getBoundingClientRect();
  return [
    epoch(),
    view?.scrollTop ?? Number.NaN,
    view?.scrollHeight ?? Number.NaN,
    box?.top ?? Number.NaN,
    box?.bottom ?? Number.NaN,
    card()?.getBoundingClientRect().top ?? Number.NaN,
    mounted.at(-1)?.getBoundingClientRect().bottom ?? Number.NaN,
    opacity(jump),
    jumpBox === undefined || box === undefined
      ? Number.NaN
      : (jumpBox.left + jumpBox.right - box.left - box.right) / 2,
    opacity(openingWords()),
    mounted.length,
    // The rows' own container, so one row that fades in as it arrives does not count.
    mounted[0] === undefined ? Number.NaN : opacity(mounted[0].parentElement),
    leavingLists(),
  ].map(tenth);
}

/** Records every frame until the scene ends. */
export class Recording {
  readonly strips = markRows();
  readonly #parts: Part[] = [];
  readonly #samples: Sample[] = [];
  readonly #wheel: (readonly [number, number])[] = [];
  #ended = false;

  constructor() {
    const frame = () => {
      if (this.#ended) return;
      const now = sample();
      // A frame laid out like the one before it says nothing new; the report has a bound.
      if (
        this.#samples.at(-1)?.every((value, at) => at === 0 || Object.is(value, now[at])) !== true
      )
        this.#samples.push(now);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** Runs one part of a scene and writes down when. */
  async part(
    scene: number,
    part: string,
    owes: Owes,
    run: () => Promise<Pick<Part, "row" | "saw"> | void>,
  ): Promise<void> {
    const from = epoch();
    const found = await run();
    this.#parts.push({ scene, part, owes, from, to: epoch(), ...found });
  }

  /** Adds the wheel a gesture sent: when, and the pixels sent up to then. */
  wheel(sent: readonly (readonly [number, number])[]): void {
    const before = this.#wheel.at(-1)?.[1] ?? 0;
    for (const [at, total] of sent) this.#wheel.push([at, before + total]);
  }

  end(): Record<string, string | number> {
    this.#ended = true;
    return {
      parts: JSON.stringify(this.#parts),
      fields: SAMPLE_FIELDS.join(" "),
      samples: JSON.stringify(this.#samples),
      wheel: JSON.stringify(this.#wheel),
    };
  }
}
