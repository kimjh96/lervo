// The check runs `ci-main-moved.mjs` reads and writes as holds on a pull request head (ADR-0786):
// which holds a head has, opening one, and failing the ones nothing can settle.
import {
  MAIN_MOVED_HOLD_TITLE,
  REQUIRED_CHECK,
  gaveWaySummary,
  gaveWayText,
  holdText,
  mainMovedHolds,
} from "./ci-main-moved.mjs";

/**
 * The `checkRuns` of the required check on `headSha`, every attempt included, the holds among them,
 * and whether the check ever `passed` there, on any `main`.
 */
export async function requiredChecksOf(api, repository, headSha) {
  const { check_runs: listed } = await api(
    `repos/${repository}/commits/${headSha}/check-runs?check_name=${encodeURIComponent(REQUIRED_CHECK)}&filter=all&per_page=100`,
  );
  const checkRuns = (listed ?? []).filter(({ name }) => name === REQUIRED_CHECK);
  return {
    checkRuns,
    holds: mainMovedHolds(checkRuns),
    passed: checkRuns.some(
      ({ status, conclusion }) => status === "completed" && conclusion === "success",
    ),
  };
}

/** The holds on `headSha`, every attempt included. */
export async function holdsOf(api, repository, headSha) {
  return (await requiredChecksOf(api, repository, headSha)).holds;
}

/**
 * Opens a hold on `headSha` for the `main` commit `mainSha`, newer than every check run before it.
 * Its text names `rerunId`, the run the sweep reruns if it ends with the hold open; without one,
 * nothing reruns the hold on its own. `cancelled` marks a hold a run cancelled before its verdict opened.
 */
export async function openHold(
  api,
  repository,
  { headSha, mainSha, runUrl, summary, rerunId, cancelled = false },
) {
  await api(`repos/${repository}/check-runs`, {
    method: "POST",
    body: {
      name: REQUIRED_CHECK,
      head_sha: headSha,
      status: "in_progress",
      external_id: mainSha,
      details_url: runUrl,
      output: { title: MAIN_MOVED_HOLD_TITLE, summary, text: holdText(rerunId, { cancelled }) },
    },
  });
}

/** Completes `hold` with `conclusion`; `runUrl`, when given, becomes its details link. */
export async function completeHold(api, repository, hold, { conclusion, runUrl, summary }) {
  await api(`repos/${repository}/check-runs/${hold.id}`, {
    method: "PATCH",
    body: {
      status: "completed",
      conclusion,
      ...(runUrl ? { details_url: runUrl } : {}),
      output: { title: MAIN_MOVED_HOLD_TITLE, summary },
    },
  });
}

/** Names in the open `hold` the `attempt` the sweep is about to cancel for it (ADR-0997). */
export async function nameGivenWay(api, repository, hold, attempt) {
  await api(`repos/${repository}/check-runs/${hold.id}`, {
    method: "PATCH",
    body: {
      output: {
        title: MAIN_MOVED_HOLD_TITLE,
        summary: gaveWaySummary(hold, attempt),
        text: gaveWayText(hold, attempt),
      },
    },
  });
}

/** Completes every open hold of a head GitHub will not run again, so it waits for a push. */
export async function refuseHolds(api, repository, holds, reason) {
  for (const hold of holds.filter(({ status }) => status !== "completed")) {
    await completeHold(api, repository, hold, {
      conclusion: "failure",
      summary: `GitHub refused to run Code quality again on this head (${reason}), so it was not verified on \`main\` at ${hold.external_id}. Push to this pull request to verify it on current \`main\`.`,
    });
  }
}

/** Why a push to `main` at `after` held `pullRequest`, for the hold's summary. */
export function holdSummary(pullRequest, after) {
  // Only a pull request selected by path carries `overlap`, so each reason builds its own text.
  const paths = () =>
    pullRequest.overlap
      .slice(0, 20)
      .map((path) => `- \`${path}\``)
      .join("\n");
  const why = {
    same_path: () => `This pull request and \`main\` at ${after} both changed:\n\n${paths()}`,
    listed_path: () =>
      `\`main\` at ${after} changed what a check's list says about paths this pull request changes:\n\n${paths()}`,
    shared_input: () => `\`main\` at ${after} changed a file every verification reads.`,
    ade_input: () =>
      `This pull request and \`main\` at ${after} both changed the ADE, whose checks read all of it.`,
    changes_unknown: () => `What \`main\` at ${after} changed could not be read.`,
    files_unknown: () => "What this pull request changes could not be read.",
  }[pullRequest.reason]();
  return `${why}\n\nThis head has to be verified on the new \`main\` (ADR-0786). If Code quality passed on it before and it is approved, land it with the others that wait: \`node scripts/quality/landing.mjs land\` (ADR-1047). If it never passed, Code quality runs on it again by itself, a few heads at a time (ADR-0971). To verify it alone, as a fix of a red \`main\` needs, run its Code quality again.`;
}
