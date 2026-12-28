import type { ImageMark } from "@lervo/session-host-contract";

import type { PreparedImage } from "../../../ports";
import { dataUrl } from "./data-url";
import { imageCache, imageMarks } from "./images";

/**
 * The images of the reply or start `key` as its message shows them the moment it leaves the card. Their identity
 * takes a digest that is not ready yet, so each stands in the cache under a name of the row's own.
 */
export function outgoingMarks(key: string, images: readonly PreparedImage[]): ImageMark[] {
  const names = images.map((image, index) => {
    const name = `${key}_${index}`;
    imageCache.put(name, dataUrl(image.mediaType, image.data));
    return name;
  });
  return imageMarks(images, names);
}
