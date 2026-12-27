// What the jobs of `ci-main-moved.mjs` say in their log when a step did not do its part: a fixed
// code first, then what happened, then what to do next or what already takes care of it.
const NOTICES = {
  budgetSpent: {
    level: "error",
    code: "ci_main_moved_budget_spent",
    text: ({ after, unheld }) =>
      `The budget ran out, so these keep their older check on ${after}: ${unheld.join(", ")}. Run this job again once the budget is back.`,
  },
  headUnheld: {
    level: "error",
    code: "ci_main_moved_head_unheld",
    text: ({ number, head, after, cause }) =>
      `#${number}: ${head} is not held on ${after} and keeps its older check (${cause}). Run this job again to hold it.`,
  },
  holdsUnsettled: {
    level: "error",
    code: "ci_main_moved_holds_unsettled",
    text: ({ head, cause }) =>
      `The holds on ${head} were not settled (${cause}). This job fails, so the merge stays refused. Run the failed jobs of this run again to settle them.`,
  },
  baseUncompared: {
    level: "warning",
    code: "ci_main_moved_base_uncompared",
    text: ({ mainSha, cause }) =>
      `Whether the tested base contains ${mainSha} was not read (${cause}). The hold for it stays open; run Code quality again to verify the head.`,
  },
  holdUnreadable: {
    level: "warning",
    code: "ci_main_moved_hold_unreadable",
    text: ({ head }) =>
      `A hold on ${head} stays open: its main commit or the tested base is unreadable. Run Code quality again to verify the head.`,
  },
  sweepUndispatched: {
    level: "warning",
    code: "ci_main_moved_sweep_undispatched",
    text: ({ cause }) =>
      `The sweep was not dispatched (${cause}). Nothing to do: the next scheduled sweep covers it.`,
  },
  statusUnwritten: {
    level: "warning",
    code: "ci_main_moved_status_unwritten",
    text: ({ subject, cause }) =>
      `${subject}: the commit status was not written (${cause}). Nothing to do: the next sweep writes it.`,
  },
  verdictUnreported: {
    level: "error",
    code: "ci_main_moved_verdict_unreported",
    text: ({ head, cause }) =>
      `The verdict on ${head} was not fully reported as its commit status (${cause}). Run this job again to report it.`,
  },
  statusesUnread: {
    level: "warning",
    code: "ci_main_moved_statuses_unread",
    text: ({ cause }) =>
      `The commit statuses of the open heads were not read (${cause}), so none was written. Nothing to do: the next sweep reads them again.`,
  },
  baseChangesUnread: {
    level: "warning",
    code: "ci_main_moved_base_changes_unheld",
    text: ({ cause }) =>
      `Base changes were not read (${cause}), so none was held. Nothing to do: the next sweep reads them again.`,
  },
  baseChangeUnchecked: {
    level: "warning",
    code: "ci_main_moved_base_change_unchecked",
    text: ({ number, cause }) =>
      `#${number}: its base change was not checked (${cause}). Nothing to do: the next sweep checks it again.`,
  },
  holdStays: {
    level: "warning",
    code: "ci_main_moved_hold_stays",
    text: ({ head }) =>
      `${head}: a hold stays open that no rerun settles. Push, or run Code quality again.`,
  },
  runMissing: {
    level: "warning",
    code: "ci_main_moved_run_missing",
    text: ({ head }) =>
      `${head}: its open hold has no Code quality run to run again. Push to start one.`,
  },
  rerunRefused: {
    level: "warning",
    code: "ci_main_moved_rerun_refused",
    text: ({ runId, cause }) =>
      `Run ${runId} cannot run again (${cause}), so the holds it was to settle failed. Push to verify the head.`,
  },
  headUnswept: {
    level: "warning",
    code: "ci_main_moved_head_unswept",
    text: ({ number, cause }) =>
      `#${number}: not swept (${cause}). Nothing to do: the next sweep reads it again.`,
  },
};

/** The log line for `kind`, a key of `NOTICES`, as a GitHub Actions annotation. */
export function notice(kind, facts) {
  const { level, code, text } = NOTICES[kind];
  return `::${level}::${code}: ${text(facts)}`;
}
