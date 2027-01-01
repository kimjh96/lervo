// The landing queue (ADR-1047): approved pull request heads that passed once wait here and reach
// `main` together, through one pull request whose Code quality verifies them joined. A request is a
// commit status on the exact head, so a later push is not in the queue until someone asks for it.
import { createHash } from "node:crypto";

import { BLOCKED } from "./landing-merge-state.mjs";
import { CHECK_STATE } from "./landing-verdict.mjs";

/** The commit status that asks for a head to land. */
export const LANDING_CONTEXT = "Landing (lervo-landing-v1)";
/** The commit status that puts a head before the others (ADR-1097). A request keeps its form without it. */
export const URGENT_CONTEXT = "Landing first (lervo-landing-v1)";
/** The branches this queue builds. */
export const LANDING_BRANCH_PREFIX = "landing/";
/** Those that join one head, which land without a pull request of their own (ADR-1214). */
export const LONE_BRANCH_PREFIX = `${LANDING_BRANCH_PREFIX}lone/`;
/** How the branches of release candidates start. */
const RELEASE_BRANCH_PREFIX = "lervo/release-";
/**
 * How the branches start that merge on their own pass: a landing's own, a release candidate's,
 * which the queue merges between two landings (`landing-release.mjs`), and the main guard's reverts,
 * which repair a red `main`.
 */
const SELF_MERGING_PREFIXES = [LANDING_BRANCH_PREFIX, RELEASE_BRANCH_PREFIX, "lervo/main-guard/"];
/**
 * How long drivers that would open the same landing agree on its branch. A driver that died before it
 * opened the pull request leaves the branch behind, so the name changes after this time.
 */
export const OPENING_WINDOW_MS = 600_000;

const WORK_RECORD = /^pli_[0-9a-f]{24}$/u;
const REQUEST =
  /^requested review=(pli_[0-9a-f]{24})(?: limit=([1-9][0-9]*))?(?: awaits-main-run=([1-9][0-9]*))?( awaits-pass)?$/u;

export const isLandingBranch = (ref) => String(ref ?? "").startsWith(LANDING_BRANCH_PREFIX);
/** Whether `ref` is the branch of a landing of one head (ADR-1214). */
export const isLoneBranch = (ref) => String(ref ?? "").startsWith(LONE_BRANCH_PREFIX);

export const isReleaseBranch = (ref) => String(ref ?? "").startsWith(RELEASE_BRANCH_PREFIX);

/** Whether a head on `ref` merges on its own pass, so that a hold has to verify it again itself. */
export const mergesItself = (ref) =>
  SELF_MERGING_PREFIXES.some((prefix) => String(ref ?? "").startsWith(prefix));

/** Whether `value` is the ID of a Lervo work record, such as a review's. */
export const isWorkRecord = (value) => WORK_RECORD.test(value ?? "");

const URGENT_PREFIX = "first because=";

/** The status description that names the work record `because` of which a head goes first. */
export const urgentDescription = (because) => `${URGENT_PREFIX}${because}`;

/** Whether the status of `URGENT_CONTEXT` puts its head first. */
export function isUrgent(status) {
  const description = status?.description ?? "";
  return (
    String(status?.state).toLowerCase() === "success" &&
    description.startsWith(URGENT_PREFIX) &&
    isWorkRecord(description.slice(URGENT_PREFIX.length))
  );
}

/**
 * The status description of a request. `limit` is the most heads its next landing may join, and
 * `awaitsMain` the run of the check it failed alone while nobody knew whether `main` was the cause.
 * `awaitsPass` says that the head was asked for before its own checks passed (ADR-1190).
 */
export function requestDescription({ review, limit, awaitsMain, awaitsPass }) {
  const part = (name, value) => (value === undefined ? "" : ` ${name}=${value}`);
  return `requested review=${review}${part("limit", limit)}${part("awaits-main-run", awaitsMain)}${awaitsPass ? " awaits-pass" : ""}`;
}

/** The request a commit status makes, or null when the status asks for nothing. */
export function parseRequest(status) {
  if (String(status?.state).toLowerCase() !== "pending") return null;
  const [, review, limit, awaitsMain, awaitsPass] = REQUEST.exec(status.description ?? "") ?? [];
  if (!review) return null;
  return {
    review,
    ...(limit === undefined ? {} : { limit: Number(limit) }),
    ...(awaitsMain === undefined ? {} : { awaitsMain: Number(awaitsMain) }),
    ...(awaitsPass === undefined ? {} : { awaitsPass: true }),
  };
}

/**
 * The branch of the landing that joins `batch` on `main`. Drivers that read the same queue get the
 * same name, and GitHub creates a branch once, so only one of them opens the landing.
 */
export function landingBranch({ batch, main, now }) {
  const window = Math.floor(now / OPENING_WINDOW_MS);
  const contents = [main, window, ...batch.map(({ head }) => head)].join(" ");
  const digest = createHash("sha256").update(contents).digest("hex").slice(0, 12);
  const prefix = batch.length === 1 ? LONE_BRANCH_PREFIX : LANDING_BRANCH_PREFIX;
  return `${prefix}${batch[0].number}-${digest}`;
}

/**
 * The heads that ask to land and the open landings, oldest first, among the open pull requests into
 * `main`. Anyone can open a pull request from a fork, whatever its branch is called, so none of
 * those is a landing. Of `loneBranches`, the landings of one head, one that got a pull request after
 * all is that pull request's landing.
 */
export function queueOf(pullRequests, loneBranches = []) {
  const isLanding = ({ branch, fork }) => !fork && isLandingBranch(branch);
  const requests = pullRequests
    .filter((pullRequest) => !pullRequest.draft && !isLanding(pullRequest))
    .map((pullRequest) => ({
      ...pullRequest,
      ...parseRequest(pullRequest.status),
      askedAt: pullRequest.status?.createdAt,
      urgent: isUrgent(pullRequest.urgency),
    }))
    .filter(({ review }) => review);
  const opened = pullRequests.filter(isLanding);
  const lone = loneBranches
    .filter(({ branch }) => !opened.some((landing) => landing.branch === branch))
    .map((landing) => {
      const request = requests.find(({ head }) => head === landing.joined);
      return { ...landing, lands: request?.number, mergeState: loneMergeState(landing, request) };
    });
  return {
    requests,
    landings: [...opened.toSorted((left, right) => left.number - right.number), ...lone],
  };
}

/** GitHub's word on merging the head of a lone landing, which counts once the landing's check passed. */
const loneMergeState = ({ checks }, request) =>
  request && checks.some(({ state }) => state === CHECK_STATE.passed)
    ? request.mergeState
    : BLOCKED;

/** The number a landing is known by: its own pull request's, or that of the one head it lands. */
export const landingNumber = ({ number, lands }) => number ?? lands;

/** Whether the marker of `readMainRed` leaves room for a red `main`; an unreadable one does. */
export const mainMayBeRed = (marker) => marker.status !== "none";

/** The limit each head carries after a landing of `size` heads failed. */
export const limitAfterFailure = (size) => Math.max(1, Math.floor(size / 2));
