#!/usr/bin/env node
// The merge a pull request run verifies (pli_50f1d9e5). GitHub fixes `github.sha`, the
// `refs/pull/N/merge` commit, when the event fires, and it can still be built on a base from
// before the newest merges: on 2026-12-02 runs started five minutes after #930 merged tested a
// main without it and failed on a test #930 had fixed. The plan job tests the pull request head
// merged into its base as it is when the run starts; every later job rebuilds that same merge.
//
//   plan   Fetches the tip of the branch the pull request merges into now, read from the API, not
//          the event's base, which a rerun keeps. GitHub's merge commit stays when its first
//          parent is that tip; otherwise the head is merged into the tip again. Writes `revision`
//          and `testedBase` to GITHUB_OUTPUT.
//   align  Rebuilds the plan's merge when the checkout holds GitHub's other commit, and fails
//          unless HEAD is then exactly the plan's revision.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";

const revisionPattern = /^[a-f0-9]{40}$/u;

function git(args, options = {}) {
  return execFileSync("git", args, { encoding: "utf8", ...options }).trim();
}

function required(name) {
  const value = process.env[name] ?? "";
  if (!revisionPattern.test(value)) throw new Error(`ci_current_merge_${name.toLowerCase()}`);
  return value;
}

/**
 * Merges `head` into `base` as one exact commit, with the base as first parent and the head as
 * second, as GitHub's merge commit has them: the same parents, tree, message, author, committer
 * and times on every runner, so each job's rebuild has the plan's revision.
 */
export function mergeExactly(head, base, run = git) {
  const time = `${run(["show", "-s", "--format=%ct", base])} +0000`;
  const identity = {
    GIT_AUTHOR_NAME: "Lervo CI",
    GIT_AUTHOR_EMAIL: "ci@lervo.invalid",
    GIT_COMMITTER_NAME: "Lervo CI",
    GIT_COMMITTER_EMAIL: "ci@lervo.invalid",
    GIT_AUTHOR_DATE: time,
    GIT_COMMITTER_DATE: time,
  };
  run(["checkout", "--quiet", "--detach", base]);
  try {
    run(
      [
        "-c",
        "commit.gpgsign=false",
        "merge",
        "--quiet",
        "--no-ff",
        "--no-edit",
        "-m",
        `Merge ${head} into ${base} for verification`,
        head,
      ],
      { env: { ...process.env, ...identity } },
    );
  } catch (error) {
    // Only a merge that started leaves something to abort; one that never started (an unreadable
    // commit, a broken checkout) keeps its own error instead of the abort's.
    try {
      run(["merge", "--abort"]);
    } catch {
      throw new Error(`ci_current_merge_failed: ${head} into ${base}: ${error.message}`, {
        cause: error,
      });
    }
    throw new Error(`ci_current_merge_conflict: ${head} does not merge cleanly into ${base}`, {
      cause: error,
    });
  }
  return run(["rev-parse", "HEAD"]);
}

/** Fetches what a merge needs: both commits and, in a shallow checkout, their history. */
function fetchFor(commits) {
  const shallow = git(["rev-parse", "--is-shallow-repository"]) === "true";
  git(["fetch", "--quiet", "--no-tags", ...(shallow ? ["--unshallow"] : []), "origin", ...commits]);
}

function output(values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
  process.stdout.write(lines.join(""));
}

/**
 * The branch pull request `number` merges into now. A rerun replays the event its run started
 * with, so the event's base can name a branch the pull request has left since: on 2026-12-09 the
 * sweep's rerun of #1604 fetched `sena/main-moved-sweep`, its stacked parent's branch, deleted
 * after that parent merged and #1604 moved to `main`, and failed on every rerun (pli_2dfbfb6c).
 */
export async function currentBaseRef(api, repository, number) {
  const pullRequest = await api(`repos/${repository}/pulls/${number}`);
  const baseRef = String(pullRequest?.base?.ref ?? "");
  if (!/^[\w./-]+$/u.test(baseRef)) throw new Error("ci_current_merge_base_ref");
  return baseRef;
}

async function plan() {
  const head = required("HEAD_SHA");
  const number = process.env.PULL_REQUEST_NUMBER ?? "";
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[1-9]\d*$/u.test(number)) throw new Error("ci_current_merge_pull_request_number");
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository)) throw new Error("ci_current_merge_repository");
  // A call that cannot be made fails the plan, never falls back to the event's base: that base
  // is wrong exactly when the pull request was retargeted.
  const baseRef = await currentBaseRef(retryTransient(githubApi()), repository, number);
  const eventBaseRef = process.env.BASE_REF ?? "";
  if (eventBaseRef && eventBaseRef !== baseRef)
    process.stderr.write(
      `The pull request merges into ${baseRef} now, not ${eventBaseRef} as when this run's event fired; verifying on ${baseRef}.\n`,
    );
  git(["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${baseRef}:refs/ci/current-base`]);
  const base = git(["rev-parse", "refs/ci/current-base"]);
  const parents = git(["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ").slice(1);
  const current = parents.length === 2 && parents[0] === base && parents[1] === head;
  const revision = current ? git(["rev-parse", "HEAD"]) : mergeExactly(head, base);
  if (!current)
    process.stderr.write(
      `GitHub's merge commit predates ${baseRef} at ${base}; verifying a fresh merge instead.\n`,
    );
  output({ revision, testedBase: base });
}

function align() {
  const head = required("HEAD_SHA");
  const base = required("TESTED_BASE");
  const revision = required("REVISION");
  if (git(["rev-parse", "HEAD"]) === revision) return;
  fetchFor([head, base]);
  const rebuilt = mergeExactly(head, base);
  if (rebuilt !== revision)
    throw new Error(`ci_current_merge_mismatch: rebuilt ${rebuilt}, the plan verified ${revision}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2];
  if (mode === "plan") await plan();
  else if (mode === "align") align();
  else throw new Error("ci_current_merge_mode");
}
