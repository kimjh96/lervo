// Marks each conversation row for the capture beside this scene (`scripts/capture-strips.swift`): a
// thin strip whose two halves name the row, so a captured frame tells which row was painted where.
// The strips lie over the rows and take no room, so they change no row's place.

/** The strip's width; each half is half of it. */
export const STRIP_PX = 12;
/** How far inside the conversation's edge the strips stand: beside the rows' column, over no text,
 * and at one place in the window whatever its size. */
const INSET_PX = 12;
/** Steps of each color channel. The capture reads the same numbers (`scroll-shots.mjs`). */
const LEVELS = 6;
const STEP = 51;
const IDS = LEVELS ** 3 - 1;

const ROWS = '[role="log"] [data-index]';

/** The key React keeps for the row, which stays while its index changes as pages load. */
function keyOf(row: Element): string {
  const name = Object.keys(row).find((key) => key.startsWith("__reactFiber$"));
  let at = name === undefined ? null : (row as unknown as Record<string, Fiber | null>)[name];
  while (at !== null && at !== undefined && at.key === null) at = at.return;
  return at?.key ?? "";
}

interface Fiber {
  readonly key: string | null;
  readonly return: Fiber | null;
}

/** The two colors of a row's number: the second is the first's complement, so a row that is still
 * fading in, whose colors are mixed with what is behind it, never reads as another row. */
function colors(id: number): readonly [string, string] {
  const levels = [id % LEVELS, Math.floor(id / LEVELS) % LEVELS, Math.floor(id / LEVELS ** 2)];
  const color = (of: (level: number) => number) =>
    `rgb(${levels.map((level) => String(of(level) * STEP)).join(",")})`;
  return [color((level) => level), color((level) => LEVELS - 1 - level)];
}

/** The strips over the mounted rows, kept while rows come and go. */
export interface Strips {
  /** The number a row's strip shows. */
  readonly idOf: (row: Element) => number;
}

/** Where the strips start in the window, before any conversation opens too. */
export function stripLeft(): number {
  const main = document.querySelector("main")?.getBoundingClientRect().left;
  if (main === undefined) throw new Error("measure_no_main");
  return Math.round(main) + INSET_PX;
}

export function markRows(): Strips {
  const left = stripLeft();
  const ids = new Map<string, number>();
  const idOf = (row: Element): number => {
    const key = keyOf(row);
    const known = ids.get(key);
    if (known !== undefined) return known;
    const id = (ids.size % IDS) + 1;
    ids.set(key, id);
    return id;
  };
  const place = (row: HTMLElement, strip: HTMLElement) => {
    strip.style.left = `${String(left - row.getBoundingClientRect().left)}px`;
  };
  const mark = () => {
    for (const row of document.querySelectorAll<HTMLElement>(ROWS)) {
      if (row.querySelector(":scope > i[data-strip]") !== null) continue;
      if (getComputedStyle(row).position === "static") row.style.position = "relative";
      const [near, far] = colors(idOf(row));
      const strip = document.createElement("i");
      strip.dataset.strip = "";
      strip.style.cssText =
        `position:absolute;top:0;width:${String(STRIP_PX)}px;height:100%;z-index:99;` +
        `pointer-events:none;background:linear-gradient(90deg,${near} 50%,${far} 50%)`;
      place(row, strip);
      row.append(strip);
    }
  };
  new MutationObserver(mark).observe(document.body, { childList: true, subtree: true });
  // A window of another width moves the column, and the strips stay where the capture reads them.
  addEventListener("resize", () => {
    for (const strip of document.querySelectorAll<HTMLElement>("i[data-strip]"))
      if (strip.parentElement !== null) place(strip.parentElement, strip);
  });
  mark();
  return { idOf };
}
