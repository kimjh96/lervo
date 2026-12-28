// What the queue writes on a head that stays in it after a failed landing (ADR-1047, decision 6). The
// head has one status slot, which the requester writes too, so a write of the queue can cover a
// withdrawal made in between. The queue's own writes therefore carry a link and a requester's do not.
// GitHub keeps every status, so before a head is used the requester's last word is read under them.
import { parseRequest, requestDescription } from "./landing-queue.mjs";

/** Keeps `head` in the queue as `request` says; `link` shows a reader what sent it back. */
export const requeue = ({ github, head, request, link }) =>
  github.writeStatus(head, "pending", requestDescription(request), link);

/** The status that took `head` out of the queue under what the queue wrote later, or null. */
async function coveredEnd(github, head) {
  for await (const status of github.landingStatuses(head))
    if (!status.targetUrl) return parseRequest(status) ? null : status;
  return null;
}

/** The `requests` whose requester still asks; a head whose end was covered leaves the queue again. */
export async function stillAsked({ github, requests }) {
  const asked = [];
  for (const request of requests) {
    const { head, status } = request;
    const end = status.targetUrl ? await coveredEnd(github, head) : null;
    if (end) await github.writeStatus(head, end.state, end.description);
    else asked.push(request);
  }
  return asked;
}
