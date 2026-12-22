// Marks each conversation row for the capture beside this scene (`scripts/capture-strips.swift`): a
// thin strip of three bands. The first two name the row, and the third changes color every
// `SEGMENT_PX` down the row, so a captured frame tells which row was painted where, even while one
// row taller than the view shows neither of its edges. The dock is marked the same way, so a frame also
// tells where the dock was painted, whatever the page has laid out since.
// The strips lie over the rows and take no room, so they change no row's place.

/** The strip's width; each band is a third of it. */
export const STRIP_PX = 12;
/** One band of the strip, over its whole height. */
const BAND = `${String(STRIP_PX / 3)}px 100%`;
/** How far inside the conversation's edge the strips stand: beside the rows' column, over no text,
 * and at one place in the window whatever its size. */
const INSET_PX = 12;
/** Steps of each color channel, from the darkest. The capture reads the same numbers
 * (`capture-strips.swift`). They stay off a channel's ends, where a saturated color lies outside
 * what the display shows and comes back as another. */
const LEVELS = 6;
const DARKEST = 60;
const STEP = 27;
const IDS = LEVELS ** 3 - 1;
/** The number the dock's strip shows; the rows share the numbers before it. */
export const DOCK_ID = IDS;
/** How far down a row each color of the third band reaches. */
export const SEGMENT_PX = 200;
/** The segments a row is marked with. Further down it, no mark tells the row's place. */
const SEGMENTS = 60;

const ROWS = '[role="log"] [data-index]';
/** The dock floats over the log's end, as the log's next sibling. */
const DOCKS = '[role="log"] + *';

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

/** The two colors of a number: the second is the first's complement, so a row that is still
 * fading in, whose colors are mixed with what is behind it, never reads as another row. */
function colors(id: number): readonly [string, string] {
  const levels = [id % LEVELS, Math.floor(id / LEVELS) % LEVELS, Math.floor(id / LEVELS ** 2)];
  const color = (of: (level: number) => number) =>
    `rgb(${levels.map((level) => String(DARKEST + of(level) * STEP)).join(",")})`;
  return [color((level) => level), color((level) => LEVELS - 1 - level)];
}

/** The third band, the same on every row: each segment in the color of its number. */
const SEGMENT_BAND = `linear-gradient(180deg,${Array.from({ length: SEGMENTS }, (_, segment) => {
  const [color] = colors(segment);
  return `${color} ${String(segment * SEGMENT_PX)}px ${String((segment + 1) * SEGMENT_PX)}px`;
}).join(",")})`;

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
    const id = (ids.size % (IDS - 1)) + 1;
    ids.set(key, id);
    return id;
  };
  const place = (row: HTMLElement, strip: HTMLElement) => {
    strip.style.left = `${String(left - row.getBoundingClientRect().left)}px`;
  };
  const marked = (box: HTMLElement) => box.querySelector(":scope > i[data-strip]") !== null;
  const stripFor = (box: HTMLElement, id: number): HTMLElement => {
    const [near, far] = colors(id);
    const strip = document.createElement("i");
    strip.dataset.strip = "";
    strip.style.cssText =
      `position:absolute;top:0;width:${String(STRIP_PX)}px;height:100%;z-index:99;` +
      `pointer-events:none;background:linear-gradient(${near},${near}) 0 0/${BAND} no-repeat,` +
      `linear-gradient(${far},${far}) 50% 0/${BAND} no-repeat,` +
      `${SEGMENT_BAND} 100% 0/${BAND} no-repeat`;
    place(box, strip);
    return strip;
  };
  const mark = () => {
    for (const row of document.querySelectorAll<HTMLElement>(ROWS)) {
      if (marked(row)) continue;
      if (getComputedStyle(row).position === "static") row.style.position = "relative";
      row.append(stripFor(row, idOf(row)));
    }
    // First in the dock, so the reply card stays its last child.
    for (const dock of document.querySelectorAll<HTMLElement>(DOCKS))
      if (!marked(dock)) dock.prepend(stripFor(dock, DOCK_ID));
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
