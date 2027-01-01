// A landing of one head (ADR-1214). Its check runs on a branch that joins the head on `main`, and when
// it passed, the head's own pull request merges. That gives `main` the tree the check verified, so no
// second pull request is needed. Only when GitHub does not merge the head's own does one open.
import { endAlone } from "./landing-alone.mjs";
import { followChecks } from "./landing-checks-end.mjs";
import { CONFLICTING, MERGEABLE } from "./landing-merge-state.mjs";
import { ownMergeRefusedLine } from "./landing-notices.mjs";
import { landingBody, landingTitle } from "./landing-pull-request.mjs";
import { mainMayBeRed } from "./landing-queue.mjs";
import { stillAsked } from "./landing-requeue.mjs";
import { stoppedProofStep } from "./landing-stopped-proofs.mjs";
import { CHECK_ENDING, CHECK_STATE, RUN_ENDED } from "./landing-verdict.mjs";

/** The step while GitHub does not admit the merge yet of a head that its landing verified. */
export const ADMITTING = "admitting";
/** How long GitHub may take to admit a head's own pull request, once its check and its holds ended. */
export const ADMITTING_LIMIT_MS = 3 * 60_000;

/** The step that gives a landing a pull request of its own, since GitHub did not merge its head's. */
export const OPENED_AFTER_REFUSAL = "opened_after_refusal";

/** Lets the landing's branch reach `main` through a pull request of its own. */
async function openItsOwn({ github, landing, member, template, log, ...why }) {
  log(ownMergeRefusedLine({ number: member.number, ...why }));
  const { branch, main } = landing;
  const members = [member];
  await github.open({
    branch,
    title: landingTitle(members),
    body: landingBody({ template, members, leftOut: [], unanswered: [], main }),
  });
  return { step: OPENED_AFTER_REFUSAL };
}

/** Merges the pull request of `member`, which the landing's check `run` verified on `main`. */
async function mergeItself({ github, landing, member, run, template, now, log }) {
  const { main, mergeState } = landing;
  const fallback = (why) => openItsOwn({ github, landing, member, template, log, ...why });
  if (mergeState === CONFLICTING) return fallback({ mergeState });
  if (!MERGEABLE.has(mergeState)) {
    const runUrl = run?.html_url;
    const holdsEnded = await github.endHolds({ head: member.head, main, runUrl, now, log });
    const checkEnded = Date.parse(run?.updated_at ?? landing.openedAt);
    const late = now - Math.max(checkEnded, holdsEnded ?? checkEnded) >= ADMITTING_LIMIT_MS;
    return late ? fallback({ mergeState }) : { step: ADMITTING };
  }
  const { refused, commit } = await github.merge(member.number, member.head);
  if (refused) return fallback({ refusal: refused.cause });
  await github.close(landing);
  return { step: "merged", commit };
}

/** Moves the open `landing` of one head on; returns the step taken, and the `commit` a merge made. */
export async function advanceLone({
  github,
  landing,
  requests,
  readMainRed,
  readProofStop,
  template,
  now,
  log,
}) {
  const { head, main, joined, checks, openedAt } = landing;
  const closed = async (step) => {
    await github.close(landing);
    return { step };
  };
  const waiting = requests.filter((request) => request.head === joined);
  const [member] = await stillAsked({ github, requests: waiting });
  if (!member) return closed("members_changed");
  // Its check verified a tree that merging the head would no longer give.
  if ((await github.mainHead()) !== main) return closed("main_moved");
  const run = await github.newestCheck(head);
  if (checks.some(({ state }) => state === CHECK_STATE.passed)) {
    // A push to `main` takes over only the pass of a run that ended.
    if (run && run.status !== RUN_ENDED) return { step: CHECK_ENDING };
    const stop = readProofStop(main);
    const before = await stoppedProofStep({ github, landing, run, stop, now: now() });
    if (before !== null) return { step: before };
    return mergeItself({ github, landing, member, run, template, now: now(), log });
  }
  const { step, ended } = await followChecks({
    ...{ github, landing, run, checks, main, openedAt },
    now: now(),
  });
  if (step) return { step };
  if (mainMayBeRed(readMainRed())) return closed("main_red");
  const { reason, values } = ended;
  await endAlone({ github, member, openedAt, reason, values, now: now() });
  return closed("split");
}
