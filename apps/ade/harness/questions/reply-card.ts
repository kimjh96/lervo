// The reply card's side of the questions harness: a files adapter the driver drops files through,
// an images adapter that prepares them, the replies the card sent, and a stop it counts, so the
// checks can press the card's button as the person would (Orin, pli_c8cb2628).
import type { FileDrag } from "../../src/ports/files";

/** The reply card's drag listener, which the driver feeds as Finder would. */
let drags: ((drag: FileDrag) => void) | null = null;

/** Files the shell describes and image files it reads, for what the driver drops on the window. */
export const FILES = {
  pasted: () => Promise.resolve([]),
  describe: (paths: readonly string[]) =>
    Promise.resolve(
      paths.map((path) => ({
        path,
        name: path.split("/").at(-1) ?? path,
        size: 84_000,
        directory: false,
        exists: true,
      })),
    ),
  readImage: () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    return new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!), "image/png"));
  },
  reveal: () => undefined,
  watchDrags: (listener: (drag: FileDrag) => void) => {
    drags = listener;
    return () => {
      if (drags === listener) drags = null;
    };
  },
};

export const IMAGES = {
  prepare: () => Promise.resolve({ mediaType: "image/png", data: "", width: 64, height: 64 }),
};

let stopped = 0;
let stoppable = false;

/** What the reply card sent and how often it stopped the turn, for the driver to read. */
export const replyCard = {
  replies: [] as { text: string; images: number }[],
  stops: () => stopped,
  /** The stop the card offers while the lead's turn can be stopped, as while it works. */
  onStop: () =>
    stoppable
      ? () => {
          stopped += 1;
          return Promise.resolve();
        }
      : undefined,
  setStoppable: (can: boolean) => {
    stoppable = can;
  },
  /** Drops files on the window, as Finder would. */
  drop: (paths: readonly string[]) => drags?.({ kind: "drop", paths }),
};
