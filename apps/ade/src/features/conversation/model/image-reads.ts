// What a failed read of a sent image means, and what the conversation may offer about it (Lervo ADE
// sessions, "Images in a message"). Only a conversation reads images, so this stays out of
// `images.ts`, which the start screen loads.
import { IMAGE_NOT_FOUND } from "@lervo/session-host-contract";

import { failureCode, gotNoAnswer, RequestFailure } from "../../../ports";

/**
 * The code shown for an image that was sent and could not be saved. The session host answers it as
 * an image not found that has a reason, which every window since image reading began accepts.
 */
const IMAGE_NOT_KEPT = "image_not_kept";

/** Why an image does not show: the failure's code, and the system's reason when it names one. */
export interface ImageReadFailure {
  readonly code: string;
  readonly reason?: string | undefined;
}

/**
 * What failed when an image was read, or `null` when nothing did: the session host was never given
 * the image, so there is nothing to show.
 */
export function imageReadFailure(failure: unknown): ImageReadFailure | null {
  const code = failureCode(failure);
  const reason = failure instanceof RequestFailure ? failure.parameters.reason : undefined;
  if (typeof reason !== "string") return code === IMAGE_NOT_FOUND ? null : { code };
  return { code: code === IMAGE_NOT_FOUND ? IMAGE_NOT_KEPT : code, reason };
}

/** Whether the image was sent and could not be saved. */
export const wasNotKept = (failure: ImageReadFailure): boolean => failure.code === IMAGE_NOT_KEPT;

/** Whether reading the image again can succeed. */
export const readAgainCanSucceed = (failure: ImageReadFailure): boolean =>
  gotNoAnswer(failure.code);
