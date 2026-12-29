// Whether a head that asks to land is approved (ADR-1047). Approvals live in the Lervo store, so the
// installed CLI answers. An answer it cannot give is never taken as one: the head is refused with
// its own code.
import {
  APPROVAL_ANSWER_INCOMPLETE,
  approvalUnknownLine,
  landingOutcome,
} from "./landing-notices.mjs";

/** How long the CLI may take to answer; past it, there is no answer. */
export const APPROVAL_TIMEOUT_MS = 30_000;

const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** The JSON object `text` holds, or null. */
function objectIn(text) {
  try {
    const value = JSON.parse(text);
    return typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** What a run of the CLI that failed says of itself: its error's code and message, or how it ended. */
function failureOf(error) {
  const said = objectIn(String(error?.stdout ?? ""))?.error;
  return said?.code ? `${said.code}: ${said.message}` : messageOf(error);
}

/**
 * Reads the approval of a commit with `run`, which runs `lervo` with these arguments and returns its
 * output: `{ approved, records, unknown }`, where `records` are those that say so and `unknown` names
 * what no record told the CLI, or `{ unread }` with why there is no answer.
 */
export function approvalReader(run) {
  return (head) => {
    let output;
    try {
      output = run(["work", "approved", "--commit", head, "--json"]);
    } catch (error) {
      return { unread: failureOf(error) };
    }
    const answer = objectIn(output);
    if (
      answer?.commit !== head ||
      typeof answer.approved !== "boolean" ||
      !Array.isArray(answer.approvals)
    )
      return { unread: APPROVAL_ANSWER_INCOMPLETE };
    const unknown = [
      ...(answer.makers?.length ? [] : ["maker"]),
      ...(answer.works?.length ? [] : ["work"]),
    ];
    const records = answer.approvals.map(({ itemId }) => itemId);
    return { approved: answer.approved, records, unknown };
  };
}

/**
 * Why `head`, said to be approved in `review`, may not ask to land, or null. What the approval
 * leaves unknown refuses nothing, but it is said in the log.
 */
export function approvalRefusal({ readApproval, head, review, log }) {
  const { unread, approved, records, unknown } = readApproval(head);
  if (unread !== undefined) return landingOutcome("approvalUnread", { head, cause: unread });
  if (!approved) return landingOutcome("notApproved", { head });
  if (!records.includes(review)) return landingOutcome("reviewMismatch", { head, review, records });
  for (const what of unknown) log(approvalUnknownLine(what, head));
  return null;
}
