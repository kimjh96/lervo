import { ImageFailure, type Images } from "../../ports/images";

const loadCanvas = async (): Promise<Images> => (await import("./canvas")).canvasImages;

/**
 * Images prepared with the webview's canvas. The drawing loads as its own chunk the first time an
 * image is prepared, so the start screen's bundle carries none of it. Calls made while it loads
 * share one load; a load that fails rejects those calls with `image_drawing_unavailable`, and the
 * next call loads it again.
 */
export function canvasImages(load: () => Promise<Images> = loadCanvas): Images {
  let images: Promise<Images> | null = null;
  const loaded = (): Promise<Images> =>
    (images ??= load().catch((failure: unknown) => {
      images = null;
      throw new ImageFailure("image_drawing_unavailable", { cause: failure });
    }));
  return {
    prepare: async (file) => (await loaded()).prepare(file),
    prepareMark: async (file) => (await loaded()).prepareMark(file),
    thumbnail: async (file, side) => (await loaded()).thumbnail(file, side),
  };
}
