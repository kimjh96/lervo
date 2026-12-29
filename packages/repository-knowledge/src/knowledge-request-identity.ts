// The IDs a request of the resident is known by: a store write's and a provider call's. Both are
// taken from the digest of what the request says, so the same request has the same ID.
import { canonicalJson, sha256 } from "./integrity.js";

const DIGEST_ALGORITHM = "sha256:";
const ID_HEX_DIGITS = 24;
const STORE_REQUEST_PREFIX = "kwr_";
const CAPTURE_PREFIX = "kcap_";

const requestId = (prefix: string, subject: unknown) =>
  `${prefix}${sha256(canonicalJson(subject)).slice(DIGEST_ALGORITHM.length).slice(0, ID_HEX_DIGITS)}`;

/** The `requestId` of the store write that says `subject`. */
export const knowledgeStoreRequestId = (subject: unknown): string =>
  requestId(STORE_REQUEST_PREFIX, subject);

/** The `captureId` of the governed provider call that asks `subject`. */
export const knowledgeCaptureId = (subject: unknown): string => requestId(CAPTURE_PREFIX, subject);
