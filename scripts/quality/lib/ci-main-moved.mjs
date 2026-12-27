// What `code-quality-main-moved.yml` and the verification job decide when `main` changes under an
// open pull request (ADR-0786). `main` is not strict, so a pass on an older base admits the merge;
// these decisions hold the required check on the heads a change on `main` can turn red and verify
// them again on the new `main`, without a push to the head.
import { adeInput } from "./ci-ade-scope.mjs";

/** The check `main` requires, which a hold reopens on the pull request head. */
export const REQUIRED_CHECK = "CI verification (lervo-ci-v1)";
/** The branch whose merges the required check guards. */
export const MAIN_BRANCH = "main";
/** The output title that marks a check run as a hold this workflow opened. */
export const MAIN_MOVED_HOLD_TITLE = "Verification on current main";
/** GitHub's compare lists at most 300 files; a list that long may be cut off. */
export const COMPARE_FILE_LIMIT = 300;

const revisionPattern = /^[a-f0-9]{40}$/u;

/** Whether `value` is a full commit id. */
export function isRevision(value) {
  return revisionPattern.test(value ?? "");
}

/**
 * Whether a change to `path` can turn any pull request's verification red, whatever that pull
 * request changed: a repository root file other than Markdown (package manifests, the lockfile,
 * lint, format and TypeScript settings), the CI checks in `scripts/quality/`, or a workflow.
 */
export function sharedInput(path) {
  if (!path.includes("/")) return !path.endsWith(".md");
  return path.startsWith("scripts/quality/") || path.startsWith(".github/workflows/");
}

/**
 * The paths the head of GitHub's compare changes against the merge base, or null when they are
 * unknown: no list, or as many files as GitHub shows at most. A renamed file counts under both
 * names. A `diverged` comparison still lists only the head's side.
 */
export function comparedPaths(comparison) {
  const files = comparison?.files;
  if (!Array.isArray(files) || files.length >= COMPARE_FILE_LIMIT) return null;
  return files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean));
}

/**
 * The paths a push to `main` changed, from GitHub's compare of the push's `before` and `after`, or
 * null when they are unknown, as in a comparison that is not `ahead`.
 */
export function changedPaths(comparison) {
  return comparison?.status === "ahead" ? comparedPaths(comparison) : null;
}

/**
 * Why a push selects every open pull request, or null when it selects by path: its paths are
 * unknown, or it changed a shared input. A list in `listed` changed only in entries that each name
 * one path, so it selects by those paths instead (ADR-0889).
 */
export function everyPullRequestReason({ changed, listed = new Map() }) {
  if (changed === null) return "changes_unknown";
  return changed.some((path) => sharedInput(path) && !listed.has(path)) ? "shared_input" : null;
}

/** Whether two paths are the same, or one is a folder above the other. */
function pathsMeet(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/**
 * The open pull requests whose merge with the new `main` can differ from the merge they were
 * verified on: each that shares a changed path with the push, each that changed a path whose list
 * entry the push changed (`listed`, a file or a folder above it), each that changes an ADE input
 * when the push changed one too, or every one for the reasons of `everyPullRequestReason`. The ADE's
 * checks and WebKit suites read the whole ADE, so a check that `main` adds or changes there can fail
 * a pull request that shares no file with it (#1421 after #1464 and #1541, ADR-0800). A pull request
 * whose own paths are unknown (`files` null) is always included.
 *
 * A list both sides changed is no shared path by itself: `entries` maps such a list to the paths
 * whose entries the pull request changed, and it counts only when one of them names a path the push
 * changed or changed the entry of. A list missing from `entries` counts as shared (ADR-0889).
 */
export function affectedPullRequests({ changed, listed = new Map(), pullRequests }) {
  const reason = everyPullRequestReason({ changed, listed });
  const touched = new Set(changed ?? []);
  const adeChanged = (changed ?? []).some(adeInput);
  const named = [...new Set([...listed.values()].flat())];
  const reached = [...named, ...touched].filter((path) => !listed.has(path));
  const shared = (path, entries) =>
    touched.has(path) &&
    (!listed.has(path) ||
      (entries?.get(path)?.some((own) => reached.some((other) => pathsMeet(own, other))) ?? true));
  const affected = [];
  for (const pullRequest of pullRequests) {
    if (reason) affected.push({ ...pullRequest, reason });
    else if (pullRequest.files === null) affected.push({ ...pullRequest, reason: "files_unknown" });
    else {
      const overlap = pullRequest.files.filter((path) => shared(path, pullRequest.entries));
      const entries = pullRequest.files.filter((path) =>
        named.some((entry) => path === entry || path.startsWith(`${entry}/`)),
      );
      if (overlap.length > 0) affected.push({ ...pullRequest, reason: "same_path", overlap });
      else if (entries.length > 0)
        affected.push({ ...pullRequest, reason: "listed_path", overlap: entries });
      else if (adeChanged && pullRequest.files.some(adeInput))
        affected.push({ ...pullRequest, reason: "ade_input" });
    }
  }
  return affected;
}

/**
 * The newest Code quality `pull_request` run of `headSha`, or null when there is none or GitHub
 * held it for approval (`action_required`), as it does for the release bot's candidate. Without a
 * run, nothing could settle a hold, so such a head is not held.
 */
export function newestPullRequestRun(runs, headSha) {
  const newest = (runs ?? [])
    .filter((run) => run.head_sha === headSha && run.event === "pull_request")
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))[0];
  if (!newest || newest.conclusion === "action_required") return null;
  return newest;
}

/** The check runs among `checkRuns` that are holds this workflow opened. */
export function mainMovedHolds(checkRuns) {
  return (checkRuns ?? []).filter(
    (run) => run.name === REQUIRED_CHECK && run.output?.title === MAIN_MOVED_HOLD_TITLE,
  );
}

const JOB_NOT_STARTED = ["queued", "waiting", "requested", "pending"];

/**
 * The verification job among a run's `jobs`. A check run the Actions token creates on the head, as
 * a hold is, joins the run's job list under the same name, with no steps and no `runs-on` labels:
 * on 2026-12-09 run 48189257786 listed hold 147921354532 as an in-progress `CI verification` job
 * before its own verification job existed. A workflow job carries its labels from the time it is
 * queued. A base-change run lists the job it calls under the caller's name.
 */
export function verificationJob(jobs) {
  return (jobs ?? []).find(
    (job) =>
      (job.labels ?? []).length > 0 &&
      (job.name === REQUIRED_CHECK || String(job.name).endsWith(` / ${REQUIRED_CHECK}`)),
  );
}

/**
 * Whether the verification job of `run` may already have read the holds of its head. A hold opened
 * before that job started is seen by it; otherwise a sweep must rerun the run once it ends. GitHub
 * lists a job only once the jobs it needs have ended, so a list of all `totalCount` jobs without it
 * means it has not started. A missing job counts as started only when the list may be cut off.
 */
export function verificationMayHaveSettled(run, jobs, totalCount) {
  if (run.status === "queued") return false;
  const verification = verificationJob(jobs);
  if (verification) return !JOB_NOT_STARTED.includes(verification.status);
  return !(Number.isInteger(totalCount) && (jobs ?? []).length >= totalCount);
}

/** The verification job's step that settles holds; a rerun keeps the definition its run started with. */
export const SETTLE_STEP = "Settle the holds a newer main opened on this head";

/**
 * Whether `run` started from a Code quality definition without `SETTLE_STEP`. GitHub reruns a run
 * with the definition it started with, so nothing in such a run would settle a hold, and the hold
 * would block the pull request until a push. A verification job that lists its steps answers it;
 * otherwise a run created before `settleSince`, when this workflow first existed, predates it. An
 * unreadable `settleSince` counts as not predating, so the pull request is held.
 */
export function runPredatesSettle({ run, jobs, settleSince }) {
  const steps = verificationJob(jobs)?.steps ?? [];
  if (steps.length > 0) return !steps.some((step) => step.name === SETTLE_STEP);
  const since = Date.parse(settleSince ?? "");
  return Number.isFinite(since) && Date.parse(run.created_at) < since;
}

/**
 * What a finished verification does with the holds of its head. `covered` maps each hold's id to
 * whether the tested base contains the `main` commit that hold was opened for, or null when that
 * could not be read. A hold the tested base does not cover asks for a rerun; an unreadable one
 * stays open, so the pull request stays blocked rather than passing on an unchecked base.
 * Otherwise every hold takes this verification's verdict. A run that gave way to another
 * (`superseded`, ADR-0783) passed without a verdict, so it settles nothing; the run it gave way to
 * settles the holds itself.
 *
 * A rerun or unknown decision names in `reopen` the newest hold it left open. This job's own check
 * run was created when the job was queued, possibly after that hold, and GitHub admits a merge on
 * the newest check run of the name (ADR-0783). So the job opens that hold again, newer than itself.
 *
 * A run whose plan gave no tested base (`untested`) and that failed tested this head on no `main`
 * at all, as when the head does not merge cleanly into `main` (#1553 on 899f78f65). Running it
 * again fails the same way, so every hold takes that failure (`untested`) instead of staying open
 * as unreadable.
 *
 * A run cancelled before any job failed (`verification` is `cancelled`) gave no verdict, with or
 * without a base: on 2026-12-09 a person cancelled 31 runs to free runners, and run 48164090332
 * failed both holds of an approved head that nothing had tested. So the holds stay open and the
 * newest open one is opened again (`cancelled`), naming this run for the sweep (`rerun`). A run
 * cancelled again after such a hold reruns nothing, since a job that ran past its time limit also
 * reads as cancelled and would rerun forever; the hold then waits for a push or a person.
 *
 * A run the sweep cancelled because a newer `main` made it stale (`gave_way`, ADR-0997) is told
 * apart by the hold that names its `attempt`. It runs again however often that happens, since each
 * time takes another push to `main`.
 */
export function settleDecision({
  holds,
  covered,
  verification,
  superseded = "",
  untested = false,
  attempt = "",
}) {
  if (holds.length === 0) return { action: "none" };
  if (superseded) return { action: "superseded" };
  if (verification === "cancelled" && holds.some((hold) => gaveWay(hold, attempt)))
    return { action: "gave_way", reopen: newestOpenHold(holds) };
  if (verification === "cancelled") {
    const reopen = newestOpenHold(holds);
    return reopen
      ? { action: "cancelled", reopen, rerun: !openedByCancel(reopen) }
      : { action: "none" };
  }
  if (untested && verification === "failure")
    return {
      action: "untested",
      conclusion: "failure",
      holds: holds.filter((hold) => hold.status !== "completed" || hold.conclusion !== "failure"),
    };
  const newest = (test) =>
    holds.filter((hold) => test(covered.get(hold.id))).sort((left, right) => right.id - left.id)[0];
  if (holds.some((hold) => covered.get(hold.id) === false))
    return { action: "rerun", reopen: newest((value) => value === false) };
  if (holds.some((hold) => covered.get(hold.id) !== true))
    return { action: "unknown", reopen: newest((value) => value !== true) };
  const conclusion = verification === "success" ? "success" : "failure";
  return {
    action: "settle",
    conclusion,
    holds: holds.filter((hold) => hold.status !== "completed" || hold.conclusion !== conclusion),
  };
}

/** The line of a hold's `output.text` that names the run the sweep reruns for it. */
const HOLD_RUN_LINE = "Run that verifies this head again: ";
/** The `output.text` of a hold that nothing reruns on its own, such as one opened as unknown. */
export const HOLD_STAYS_TEXT =
  "Nothing reruns this hold on its own; push or run Code quality again.";

/** The line of a hold's `output.text` that marks a hold a run cancelled before its verdict opened. */
export const HOLD_CANCELLED_LINE = "Opened again because a run was cancelled before its verdict.";

/**
 * The `output.text` of a hold: the run the sweep reruns once it ends with this hold open, or
 * `HOLD_STAYS_TEXT` when `runId` is not a run id. A hold a cancelled run opened also carries
 * `HOLD_CANCELLED_LINE`, so the next cancelled run reruns nothing (`settleDecision`).
 */
export function holdText(runId, { cancelled = false } = {}) {
  const request = /^[1-9][0-9]*$/u.test(String(runId ?? ""))
    ? `${HOLD_RUN_LINE}${runId}`
    : HOLD_STAYS_TEXT;
  return cancelled ? `${request}\n${HOLD_CANCELLED_LINE}` : request;
}

/** The line of a hold's `output.text` that names the attempt the sweep cancelled for it (ADR-0997). */
const HOLD_GAVE_WAY_LINE = "Cancelled because a newer main made it stale: ";

/** One attempt of a run, as a hold names it. A rerun keeps its run's id, so the id is not enough. */
export function attemptName(runId, attempt) {
  return `${runId}/${attempt}`;
}

/** The `output.text` of `hold` once the sweep cancels `attempt` for it. */
export function gaveWayText(hold, attempt) {
  return [hold.output?.text, `${HOLD_GAVE_WAY_LINE}${attempt}`].filter(Boolean).join("\n");
}

/** What a person reads in `hold` once the sweep cancels `attempt` for it, after why it was held. */
export function gaveWaySummary(hold, attempt) {
  return `${hold.output?.summary ?? ""}\n\nRun attempt ${attempt} tested this head on an older \`main\` than ${hold.external_id}, so its pass could not admit the merge. It was cancelled to free its runners, and the head runs again on current \`main\` in its turn (ADR-0997).`;
}

/** What a person reads in the hold a cancelled run opens again after it gave way to `mainSha`. */
export function rerunInTurnSummary(mainSha) {
  return `This run was cancelled because it tested this head on a \`main\` older than ${mainSha}, so its pass could not admit the merge. The sweep runs it again on current \`main\` in its turn (ADR-0997).`;
}

/** Whether `hold` is open and names `attempt` as cancelled for it. */
function gaveWay(hold, attempt) {
  const text = hold.output?.text;
  return (
    hold.status !== "completed" &&
    typeof text === "string" &&
    text.split("\n").includes(`${HOLD_GAVE_WAY_LINE}${attempt}`)
  );
}

/** Whether a cancelled run opened `hold` (`holdText` with `cancelled`). */
export function openedByCancel(hold) {
  const text = hold?.output?.text;
  return typeof text === "string" && text.split("\n").includes(HOLD_CANCELLED_LINE);
}

/**
 * What `hold`'s `output.text` asks of the sweep: `{ runId }` for the run it names, `{ stays: true }`
 * for a hold nothing reruns, or `{ legacy: true }` for a hold opened before holds named their run.
 */
export function holdRequest(hold) {
  const text = hold?.output?.text;
  if (typeof text !== "string" || text === "") return { legacy: true };
  const line = text.split("\n").find((value) => value.startsWith(HOLD_RUN_LINE));
  const runId = line?.slice(HOLD_RUN_LINE.length);
  return /^[1-9][0-9]*$/u.test(runId ?? "") ? { runId: Number(runId) } : { stays: true };
}

/** The newest hold among `holds` that is still open, or undefined. */
export function newestOpenHold(holds) {
  return (holds ?? [])
    .filter((hold) => hold.status !== "completed")
    .sort((left, right) => Date.parse(right.started_at) - Date.parse(left.started_at))[0];
}

/** When the latest attempt of `run` started, in milliseconds; NaN when GitHub gave no time. */
export function attemptStartedAt(run) {
  return Date.parse(run.run_started_at ?? run.created_at);
}

/**
 * What the sweep does for a head with `holds` and `run`, the run its newest open hold names. A run
 * that ends with a hold open settled nothing for it, so the sweep reruns it, but only when the hold
 * is newer than the run's latest attempt: an attempt that started after the hold and still left it
 * open would leave it open again, so that hold `stays` for a push or a person instead of looping.
 */
export function sweepDecision({ holds, run, headSha }) {
  const newest = newestOpenHold(holds);
  if (!newest) return "settled";
  if (holdRequest(newest).stays) return "stays";
  if (!run || run.head_sha !== headSha) return "no_run";
  if (run.status !== "completed") return "running";
  if (headSuperseded(run)) return "superseded";
  const attempt = attemptStartedAt(run);
  const opened = Date.parse(newest.started_at);
  if (!Number.isFinite(attempt) || !Number.isFinite(opened)) return "stays";
  return opened >= attempt ? "rerun" : "stays";
}

/**
 * Whether a push moved the open pull request of `run` past the run's head. GitHub lists in
 * `pull_requests` the open pull requests of the run's branch with their current heads. When none
 * of them is at the run's head, a rerun verifies a commit no pull request carries. While the runs of
 * a pull request shared a concurrency group it also cancelled the run of the current head: on
 * 2026-12-08 a wait reran #1564's caedbc89a at 19:49:15Z and cancelled 7b83c1dd3's run three seconds
 * later.
 * An empty list proves nothing (it is empty once the pull request merges), so the run counts as
 * current.
 */
export function headSuperseded(run) {
  const pullRequests = run?.pull_requests ?? [];
  return (
    pullRequests.length > 0 &&
    !pullRequests.some((pullRequest) => pullRequest.head?.sha === run.head_sha)
  );
}

/**
 * Whether anything verifies `headSha` on the base it got at `changedAt` (pli_57ba1bc5): a Code
 * quality or base-change `pull_request` run of the head whose latest attempt started then or later,
 * so its plan read the new base, or a hold opened then or later, which the sweep follows to its
 * verdict. A base-change run that skipped its jobs was a title or body edit and verified nothing.
 * An unreadable change time proves nothing, so nothing counts as verifying it.
 */
export function verifiedSinceBaseChange({ headSha, changedAt, runs = [], holds = [] }) {
  const since = Date.parse(changedAt ?? "");
  if (!Number.isFinite(since)) return false;
  const startedSince = (value) => Date.parse(value ?? "") >= since;
  return (
    runs.some(
      (run) =>
        run.head_sha === headSha &&
        run.event === "pull_request" &&
        run.conclusion !== "skipped" &&
        startedSince(run.run_started_at ?? run.created_at),
    ) || holds.some((hold) => startedSince(hold.started_at))
  );
}
