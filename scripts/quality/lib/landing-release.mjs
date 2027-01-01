// A release candidate in the landing queue (ADR-0767). Its tag names a commit that passed every check,
// so it merges behind `main` without another one. Any merge beside the queue makes an open landing
// start again, so the queue merges the candidate itself, after one landing and before the next.
import { RELEASE_BOT, RELEASE_PREPARATION_SUBJECTS } from "./ci-release-metadata.mjs";
import { CONFLICTING, MERGEABLE } from "./landing-merge-state.mjs";
import { leftQueueDescription, mergeRefusedLine } from "./landing-notices.mjs";
import { isReleaseBranch } from "./landing-queue.mjs";
import { stillAsked } from "./landing-requeue.mjs";

/** The step while every head that waits is a release GitHub does not let merge yet. */
export const RELEASE_WAITS = "release_waits";
/** GitHub answers these while it still takes in the merge before, so the next step tries again. */
const PASSING_REFUSALS = new Set([405, 409]);
/** A line of `git ls-remote --tags` for a CLI or an ADE release; `^{}` marks an annotated tag's commit. */
const RELEASE_TAG_LINE = /^([0-9a-f]{40})\trefs\/tags\/(?:ade-)?v\d+\.\d+\.\d+(?:\^\{\})?$/u;

/** Whether `tip`, the newest commit of a head, is the release bot's preparation of a CLI or an ADE release. */
const isPreparation = (tip) =>
  tip?.author === RELEASE_BOT && Object.values(RELEASE_PREPARATION_SUBJECTS).includes(tip.subject);

/**
 * Whether a head is a release: by its `tip`, because a feature pull request can carry one too, or by
 * its `branch`, when somebody added a commit to a candidate. Only a tag then lets it merge.
 */
export const isRelease = ({ branch, tip }) => isPreparation(tip) || isReleaseBranch(branch);

/** Whether a release tag on the remote names exactly `head`. Throws when Git gives no answer. */
export function isReleaseTagged({ git, head, remote = "origin" }) {
  const { status, stdout, stderr } = git(["ls-remote", "--tags", remote]);
  if (status !== 0)
    throw new Error(
      `landing_release_tags_unread: Git could not list the tags of ${remote}. ${stderr.trim()}`,
    );
  return stdout.split("\n").some((line) => RELEASE_TAG_LINE.exec(line)?.[1] === head);
}

/**
 * Merges the candidate `request`, or returns null when it has to wait or left the queue. `pause()`
 * gives GitHub time to take in the merge before, after its first refusal.
 */
async function mergeOne({ github, request, log, pause }) {
  const { number, head, mergeState } = request;
  const leave = async (reason, values) => {
    await github.writeStatus(head, "failure", leftQueueDescription(reason, values));
    return null;
  };
  if (!(await github.releaseTagged(head))) return leave("releaseUntagged");
  if (mergeState === CONFLICTING) return leave("releaseConflicts");
  if (!MERGEABLE.has(mergeState)) return null;
  let { refused, commit } = await github.merge(number, head);
  if (PASSING_REFUSALS.has(refused?.status)) {
    await pause();
    ({ refused, commit } = await github.merge(number, head));
  }
  if (!refused) return { step: "merged", commit, landing: number };
  log(mergeRefusedLine({ landing: number, cause: refused.cause }));
  return PASSING_REFUSALS.has(refused.status)
    ? null
    : leave("mergeRefused", { number, status: refused.status });
}

/**
 * Merges the first of `releases` that can merge now, or returns null. One that cannot holds back no
 * other head: it waits for the next time that no landing is open. Call it only when none is.
 */
export async function mergeRelease({ github, releases, ...rest }) {
  for (const request of await stillAsked({ github, requests: releases })) {
    const merged = await mergeOne({ github, request, ...rest });
    if (merged) return merged;
  }
  return null;
}
