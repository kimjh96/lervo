import { ImageFailure } from "./images";
import { RequestFailure } from "./session-host";

/**
 * The code a failure shows: the core's own when the core refused the request, which the protocol
 * passes on beside its broader one, such as `application_failed`; else the protocol's, or the
 * image's for an image that could not be read or prepared. Anything else means the session host
 * could not be reached.
 */
export function failureCode(failure: unknown): string {
  if (failure instanceof RequestFailure) {
    const { coreCode } = failure.parameters;
    return typeof coreCode === "string" ? coreCode : failure.code;
  }
  if (failure instanceof ImageFailure) return failure.code;
  return "session_host_unavailable";
}

/**
 * What a failure opens to: the code it shows, and what else the refusal said, such as its stage and
 * reason. The core's code is left out of the parameters, since it is the code shown.
 */
export function failureDetails(failure: unknown): {
  code: string;
  parameters: RequestFailure["parameters"];
} {
  const code = failureCode(failure);
  if (!(failure instanceof RequestFailure)) return { code, parameters: {} };
  const { coreCode, ...others } = failure.parameters;
  return { code, parameters: coreCode === code ? others : failure.parameters };
}
