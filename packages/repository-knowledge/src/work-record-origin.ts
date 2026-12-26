import type { WorkRecord } from "./work-record.js";

/**
 * Whether the record is work an agent gave that names no message of the owner's (ADR-0992). The
 * owner's and Lervo's records and a question need none.
 */
export const originUnknown = (record: WorkRecord): boolean =>
  record.origin === undefined && record.requester.kind === "agent" && record.question !== true;
