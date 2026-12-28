// Lets the heads of a landing that failed stand together again (ADR-1080). A failure halves the
// landing until its cause is alone, which only costs runs when the cause lies outside every head, such
// as a test that fails now and then. Whoever found that cause names its record, and nobody has to
// withdraw a head and ask for it again.
import { landingMembers } from "./landing-pull-request.mjs";
import { landingOutcome } from "./landing-notices.mjs";
import { isLandingBranch, isWorkRecord, queueOf } from "./landing-queue.mjs";
import { requeue } from "./landing-requeue.mjs";

/** Whether `request` still carries what the failed `landing` gave it, and nothing later did. */
function heldBack({ limit, awaitsMain, status }, { landing, url }) {
  if (awaitsMain !== undefined) return awaitsMain === landing;
  return limit !== undefined && (!status.targetUrl || status.targetUrl === url);
}

/** Frees the heads that wait since `landing` failed, whose `cause` a work record holds. */
export async function rejoin({ github, landing, cause }) {
  if (!isWorkRecord(cause)) return landingOutcome("causeMissing");
  if (!Number.isSafeInteger(landing) || landing < 1) return landingOutcome("badArguments");
  const { body, head, merged, state } = await github.pullRequest(landing);
  const members = landingMembers(body);
  if (!isLandingBranch(head.ref) || !members || merged || state === "open")
    return landingOutcome("notFailed", { landing });
  const failed = { landing, url: github.pullRequestUrl(landing) };
  const joined = new Set(members.map((member) => member.head));
  const { requests } = queueOf(await github.openPullRequests());
  const freed = requests.filter((request) => joined.has(request.head) && heldBack(request, failed));
  if (freed.length === 0) return landingOutcome("nothingHeldBack", { landing });
  // Written as the queue's own words, so a withdrawal made meanwhile still counts.
  for (const request of freed)
    await requeue({
      github,
      head: request.head,
      request: { review: request.review },
      link: failed.url,
    });
  const outcome = landingOutcome("rejoined", {
    landing,
    cause,
    numbers: freed.map(({ number }) => number),
  });
  await github.comment(landing, `${outcome.code}: ${outcome.text}`);
  return outcome;
}
