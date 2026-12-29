// Which stage of the working line shows in the room its row gives (Lervo ADE rooms, "The working
// line"). The view measures; these rules decide.

/** The room a fuller stage needs beyond its width before the line steps back to it. */
const STEP_BACK_PX = 24;

/** The stage last fit: for which words, among how many stages. */
export interface LineFit {
  readonly key: string;
  readonly stages: number;
  readonly index: number;
  /** Whether the room is too narrow even for it, so an ellipsis cuts its words. */
  readonly cut: boolean;
}

/** Whether `width` fits in `room`, past the part of a pixel a browser rounds. */
export const fitsIn = (width: number, room: number): boolean => width <= room + 0.5;

/**
 * The stage to show for stage `widths` in `room`: the first that fits, or the last when none does.
 * A stage fuller than the one `shown` takes 24 px beyond its width, so the line never flips.
 */
export function fittedStage(widths: readonly number[], room: number, shown: number | null): number {
  const fits = widths.findIndex((width) => fitsIn(width, room));
  const first = fits === -1 ? Math.max(0, widths.length - 1) : fits;
  if (shown === null || first >= shown) return first;
  const roomy = widths.findIndex((width) => width + STEP_BACK_PX <= room);
  return roomy === -1 || roomy > shown ? shown : roomy;
}

/** The fit after measuring: new words among as many stages step back from the stage last shown. */
export function nextFit(
  last: LineFit,
  key: string,
  widths: readonly number[],
  room: number,
): LineFit {
  const index = fittedStage(widths, room, last.stages === widths.length ? last.index : null);
  const cut = !fitsIn(widths[index] ?? 0, room);
  return last.key === key &&
    last.stages === widths.length &&
    last.index === index &&
    last.cut === cut
    ? last
    : { key, stages: widths.length, index, cut };
}

/** The stage to show before new words are measured: the one last shown, among as many stages. */
export const heldStage = (last: LineFit, stages: number): number =>
  last.stages === stages ? last.index : 0;
