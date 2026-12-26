// Images of a turn that brings an agent in (Lervo ADE sessions, "Images in a message"). The start
// screen and an open conversation both send them with `room.join`.
import type { SentImage } from "@lervo/session-host-contract";

import { RequestFailure } from "../../../ports";

/**
 * The code of a turn held back because the session host that runs would drop its images from
 * `room.join`: one from before the release that takes them, until Lervo restarts.
 */
export const JOIN_IMAGES_UNSUPPORTED = "join_images_unsupported";

/** Fails a turn whose images a join would lose, before anyone gets it without them. */
export function keepJoiningImages(images: readonly unknown[], joinTakesImages: boolean): void {
  if (images.length > 0 && !joinTakesImages) throw new RequestFailure(JOIN_IMAGES_UNSUPPORTED);
}

/** A request's `images`, which only a turn that has some names. */
export function withImages(images: readonly SentImage[]): { images?: SentImage[] } {
  return images.length === 0 ? {} : { images: [...images] };
}
