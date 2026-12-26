// The open pull requests into `main` whose base changed with nothing verifying them since
// (pli_57ba1bc5). When GitHub moves a stacked pull request to `main` once its parent merges, it
// sends an `edited` event that `code-quality-base-change.yml` takes. Of the 39 base changes from
// 2026-12-03 to 2026-12-17, two started no run of it: #1428 at 2026-12-08T04:13:47Z and #1765 at
// 2026-12-17T21:42:55Z, both moved by kimjh96's merge of the parent. Each such head is held and its
// run verifies it again (ADR-0828). One GraphQL query reads the newest base change of every open
// pull request into `main`, so a sweep's cost follows the open pull requests, not their history.
import { isRevision, verifiedSinceBaseChange } from "./ci-main-moved.mjs";
import { BudgetSpentError } from "./ci-github-rest.mjs";
import { holdOne, lazySettleSince } from "./ci-main-moved-hold-one.mjs";
import { holdsOf } from "./ci-main-moved-holds.mjs";
import { VERIFYING_WORKFLOWS, headRuns } from "./ci-main-moved-head-runs.mjs";
import { notice } from "./ci-main-moved-notices.mjs";
import { openPullRequestNodes } from "./ci-open-pull-requests.mjs";

const BASE_CHANGE_FIELDS = `number headRefOid baseRefOid
        timelineItems(last: 1, itemTypes: [BASE_REF_CHANGED_EVENT, AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT]) {
          nodes {
            ... on BaseRefChangedEvent { createdAt previousRefName }
            ... on AutomaticBaseChangeSucceededEvent { createdAt oldBase }
          }
        }`;

/**
 * Every open pull request into `main` whose base ever changed: its head, `main`'s commit, and when
 * the newest change came and from which branch. An answer with errors or without its list throws.
 */
export async function baseChanges(api, repository) {
  const nodes = await openPullRequestNodes(api, repository, {
    fields: BASE_CHANGE_FIELDS,
    code: "ci_main_moved_base_changes_unread",
  });
  return nodes.flatMap((node) => {
    const change = node?.timelineItems?.nodes?.[0];
    if (!change) return [];
    return {
      number: node.number,
      head: node.headRefOid,
      base: node.baseRefOid,
      changedAt: change.createdAt,
      from: change.previousRefName ?? change.oldBase ?? null,
    };
  });
}

/**
 * Whether a run or a hold verifies `change`'s head on the base it got. Each read stops the check
 * once something verifies it: the head's Code quality runs, which a push after the change starts,
 * then its base-change runs, then its holds.
 */
async function verifiedSince(api, repository, change) {
  const { head: headSha, changedAt } = change;
  for (const workflow of VERIFYING_WORKFLOWS) {
    const runs = await headRuns(api, repository, workflow, headSha);
    if (verifiedSinceBaseChange({ headSha, changedAt, runs })) return true;
  }
  const holds = await holdsOf(api, repository, headSha);
  return verifiedSinceBaseChange({ headSha, changedAt, holds });
}

/** Why the sweep held a pull request whose base changed, for the hold's summary. */
function baseChangeSummary(change) {
  const from = change.from ? ` from \`${change.from}\`` : "";
  return `GitHub changed this pull request's base${from} to \`main\` at ${change.changedAt}, and no Code quality run started on the new base.\n\nCode quality verifies this head again on \`main\` at ${change.base} (ADR-0828).`;
}

/**
 * Holds each open pull request into `main` whose base changed with no run or hold since, as `hold`
 * holds a head a push can turn red: its own run verifies it again, and that run's plan reads the
 * base as it is now (pli_57ba1bc5). `skip` names the pull requests this push held already. A read
 * that fails, for the list or for one head, is the outcome `error` and the others go on.
 */
export async function holdBaseChanges({
  api,
  repository,
  runUrl,
  skip = new Set(),
  sleep,
  log = console.log,
  settleSince = lazySettleSince(api, repository, log),
}) {
  let changes;
  try {
    changes = await baseChanges(api, repository);
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    log(notice("baseChangesUnread", { cause: error.message }));
    return [{ number: "every", reason: "base_change", outcome: "error" }];
  }
  const outcomes = [];
  for (const change of changes) {
    if (skip.has(change.number) || !isRevision(change.head) || !isRevision(change.base)) continue;
    let outcome;
    try {
      if (await verifiedSince(api, repository, change)) continue;
      outcome = await holdOne({
        api,
        repository,
        after: change.base,
        runUrl,
        pullRequest: { number: change.number, head: change.head },
        summary: baseChangeSummary(change),
        settleSince: await settleSince(),
        sleep,
        log,
      });
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(notice("baseChangeUnchecked", { number: change.number, cause: error.message }));
      outcome = "error";
    }
    outcomes.push({ number: change.number, reason: "base_change", outcome });
  }
  return outcomes;
}
