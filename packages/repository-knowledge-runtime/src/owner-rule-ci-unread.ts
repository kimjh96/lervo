// Why the daily owner rule report shows a `ci` count as unknown (ADR-0785, ADR-0962): one fixed code
// with its words, whether GitHub, this repository, or this Mac's own record was not read.
import { CHECK_FORGE_UNREAD } from "./check-forge-error.js";

const UNREAD = {
  ...CHECK_FORGE_UNREAD,
  ci_workflows_unreadable: "the repository's workflows could not be read",
  ci_runs_unkept: "the runs read could not be kept on this Mac, or read back",
  ci_read_unfinished: "the day's jobs were still being read when its report had to be written",
  ci_read_failed: "the CI read failed",
  point_results_unreadable: "the day's point results could not be read",
  point_results_unrecorded: "the results could not be recorded",
} as const;

export type OwnerRuleCiUnreadCode = keyof typeof UNREAD;

export function isOwnerRuleCiUnreadCode(value: unknown): value is OwnerRuleCiUnreadCode {
  return typeof value === "string" && Object.hasOwn(UNREAD, value);
}

/** The code and its words, as the report keeps and shows them. */
export function ownerRuleCiUnread(code: OwnerRuleCiUnreadCode): {
  status: "unreadable";
  reason: string;
} {
  return { status: "unreadable", reason: `${code}: ${UNREAD[code]}` };
}
