# ADR-0871: Let normalization debt reach its own stages without canonical assessment

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0445](../0445-scope-baseline-assessment-to-observed-obligations.md)
Amended by: [ADR-0958](../../../semantics/normalization/0958-take-turns-between-canonical-assessment-and-normalization.md) (normalization takes a turn after every canonical workset; each document is still assessed before its own normalization)

## Context

ADR-0445 selects semantic assessment paths from observed obligations. One of them was every document still waiting for normalization. Canonical assessment then hands off to `normalization_generation` only after its cursor passes the whole selected scope.

On the installed Mac, the `lervo` repository had a clean working tree and no open canonicalization candidates. Even so, all 1,291 of its assessment paths came from normalization debt (12-22 04:03Z baseline). A canonical workset holds at most three sources under the delegation ceilings. Each workset needs an assessment, an independent review, and an integration. One obligation moved its cursor from 0 to 8 between 04:11Z and 07:58Z on 12-21. Settled dispositions rose from 1 to 15 between 12-19 and 12-22, while normalization debt rose from 1,275 to 1,306.

From the first recorded convergence event on 11-28 through 12-22, no obligation recorded a `normalization_generation`, `normalization_review`, `normalization_apply`, or `lifecycle_verification` stage. Debt never fell on any day. Provider calls went to unchanged, committed documents only because they had not been normalized yet. ADR-0445 itself says such files should consume no provider review.

## Decision

- A document that only waits for normalization is not a semantic assessment obligation. The baseline selects assessment paths from current Git changes, unresolved change events, historical obligations, and open canonicalization candidate bindings.
- A pending document that also has one of those obligations stays in the assessment scope, so a changed document is still assessed before an obligation moves on to normalization.
- Normalization debt is still counted in `debtCounts.normalization` and bound in the debt digest through `normalizationPaths`. The normalization stages take it with their own independent generator, reviewer, exact target hashes, and apply fences. Full currency still requires current normalization records.
- Settled dispositions, carried progress, and the ADR-0435 handoff after a canonical rejection are unchanged.
- A committed edit that left no change event, such as a commit made where Lervo has no git hook, is no longer assessed. Before this change only an edited document reached assessment that way, and only because the edit made it normalization debt again; an edited code file never did. The commit observation gap belongs to change capture. Normalization still regenerates the edited document.
- A document no longer enters the canonical workset only because it waits for normalization, so it no longer reaches an assessment of changed code that way. Review context finds a governing document through instruction links, source links, and the knowledge query. The query corpus holds only stored concepts, so a document that waits for normalization is reached only through links until normalization stores it. This change lets normalization run, so that gap closes once the normalization stages take the document.

## Failure and privacy

No event, field, or failure code changes. When the canonical scope is empty, assessment records its existing `empty_scope` proof with no provider call, and the obligation goes on to normalization through the existing stage chain.

## Verification

- A focused baseline test commits a document that waits for normalization and has no other obligation, and shows it is not an assessment path while it still counts as normalization debt. After an edit makes it a Git change, it becomes an assessment path.
- The canonical rejection tests no longer expect the committed `docs/specs/runtime.md` in a canonical workset. Their rejected sources are new or edited documents, and the halving case writes four of them so the workset still halves from four to two to one.
- Two baseline tests commit `src/runtime.ts` with no change and no normalization debt. A change event whose queue admission was dropped puts it in the assessment scope, and so does an open canonicalization candidate that binds it. Removing either obligation from the baseline fails its test.
- The shared runtime fixture's `AGENTS.md` links `docs/specs/runtime.md`, so the canonical integration tests reach their target through review context instead of through normalization debt. The worker privacy test and the rejected assessment retry test edit that document so that assessment has an obligation.
- Installed verification: on a build with this change, the `lervo` repository records a `normalization_generation` stage, and its normalization debt count falls over one measured day.
