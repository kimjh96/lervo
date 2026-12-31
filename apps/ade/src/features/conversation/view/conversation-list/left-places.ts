import { afterFrames, FRAMES_TOLD, REST_PX } from "./scroll-thread";

/** The places the list moved the view from, each until the thread that scrolls can tell it no more. */
export interface LeftPlaces {
  /** Counts the frames in which `place` can be told from now on. */
  readonly keep: (place: number) => void;
  /** The place kept that a scroll `told`, or undefined when it told none of them. */
  readonly at: (told: number) => number | undefined;
  readonly isEmpty: () => boolean;
  readonly forget: () => void;
}

export function leftPlaces(): LeftPlaces {
  let left: readonly { readonly place: number }[] = [];
  return {
    keep: (place) => {
      const each = { place };
      left = [...left.filter((other) => other.place !== place), each];
      afterFrames(FRAMES_TOLD, () => {
        left = left.filter((other) => other !== each);
      });
    },
    at: (told) => left.find(({ place }) => Math.abs(told - place) < REST_PX)?.place,
    isEmpty: () => left.length === 0,
    forget: () => {
      left = [];
    },
  };
}
