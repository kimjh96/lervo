/**
 * A row's height as the list lays it out, to the fraction of a pixel. The room the list keeps for a
 * row it does not mount is this height, so a row that leaves the mounted rows above the reader
 * leaves room exactly as tall as it stood, and the rows under it stay. A whole-pixel height, as
 * `offsetHeight` and the virtualizer's own measure read it, left up to half a pixel per row, and
 * the reader's row strayed 1.2 px from the scroll in one step of a local run of the CI scroll scene.
 * The border box an observer reports is untouched by the rows' arrival transform; a row measured
 * before any report reads its box as laid out, which a translation does not change.
 */
export const rowHeight = (element: Element, entry?: ResizeObserverEntry): number =>
  entry?.borderBoxSize[0]?.blockSize ?? element.getBoundingClientRect().height;
