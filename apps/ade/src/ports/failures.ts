import { ImageFailure } from "./images";
import { RequestFailure } from "./session-host";

/**
 * The code a failure shows: the protocol's for a refused request, the image's for an image that
 * could not be read or prepared; anything else means the session host could not be reached.
 */
export function failureCode(failure: unknown): string {
  if (failure instanceof RequestFailure || failure instanceof ImageFailure) return failure.code;
  return "session_host_unavailable";
}
