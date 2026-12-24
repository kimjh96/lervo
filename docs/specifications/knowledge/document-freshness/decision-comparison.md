# Decision record comparison

This contract implements [ADR-0928](../../../decisions/knowledge/documents/links/0928-compare-each-new-decision-record-with-the-older-ones.md). Lervo compares what a new decision record decides with what the older ones decide, and shows a difference that neither header declares.

## What is compared

A decision record is a Markdown document with its own ADR number, read as the [relation web](../../../specs/repository-knowledge-compilation/relation-web.md) reads it. `packages/repository-knowledge/src/decision-record-text.ts` names a record by the hash of its text without header lines and its own number. `packages/repository-knowledge/src/decision-comparison-older-records.ts` lists the older records in force, newest first, without those whose change is already declared. A merged record is compared with the ones numbered below it; one not merged yet is compared with all of them.

## Questions and answers

`packages/repository-knowledge/src/decision-comparison-contract.ts` owns the three questions, their response schemas, and the limits:

- `pick` reads the new record and the older paths, and names at most 8. Records linked under `Related:` are added.
- `judge` reads at most 5 older records, or 200,000 bytes of them.
- `confirm` reads one older record in a new session, without the first answer.

An answer that differs must quote both records word for word; otherwise the pair is `unknown`. A record the answer leaves out is `unknown` too. `packages/repository-knowledge-runtime/src/decision-comparison-questions.ts` asks the next open question and saves the answer, its calls, and its tokens.

## In the worker cycle

`packages/repository-knowledge-runtime/src/decision-comparison-step.ts` runs two lanes under the budgets of ADR-0928. The `requested` lane runs after owner-turn work and reports `comparedRequests`. The `backlog` lane runs in `packages/repository-knowledge-runtime/src/document-upkeep.ts`, before the back-link step, and reports `comparedBacklog`. Each reports `completed` with its calls, failures, open records, and whether it was deferred; or `no_records`, `yielded`, `unavailable` with `relation_web_stale`, or `failed` with its message. `packages/repository-knowledge-runtime/src/relation-web-at-head.ts` gives this step and the back-link step the web that describes `HEAD`.

A request ends when its decision is merged, its checkout or its object is gone, or it is 30 days old. When Git cannot run, the request stays.

`packages/repository-knowledge/src/decision-comparison-store.ts` owns the private state in `.lervo/state/decision-comparisons.sqlite`.

## Where the agent sees it

`apps/cli/src/decision-comparison-checkout.ts` connects a checkout to that state, and `packages/repository-knowledge/src/decision-comparison-notice.ts` decides whether a difference still stands and words it.

- **Commit:** the gate notes the staged decision records within 1 second. Without Lervo's `pre-commit` hook, the provider hook notes the working bytes before the command.
- **First `Stop`:** shows each difference once, in the same block as the other turn-end checks. It waits for no answer.
- **Push and merge:** the provider hook shows every difference that stands and the records not compared yet, within 500 ms. It does not refuse the command.

A message shows at most 3 differences and counts the rest.

## Commands

- `lervo knowledge decisions [--root <path>] [--json]` shows how many merged records are compared, the pairs by state, kept pairs, calls and tokens, and every undeclared difference of the checkout and of the merged records. `packages/repository-knowledge/src/decision-comparison-report.ts` counts them. Calls whose tokens the provider did not report are counted apart.
- `lervo knowledge decisions keep <new-record> <older-record> --reason <text>` records that both can be followed as written.

`apps/cli/src/knowledge-decisions-command.ts` owns both.

## The line in the older record

When a merged, accepted record differs and no header says so, the [back-link step](operations.md) inserts `Amended by:` into the older record. The candidate's claim names the comparison as its source. A line that was reverted, a kept pair, and a `proposed` record write nothing.
