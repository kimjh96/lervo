# Replay of change-time freshness checks

Status: `measured`
As of: 2026-12-04

This is the evidence for [ADR-0709](../../decisions/knowledge/documents/freshness/0709-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md). It replays the proposed suspicion rules against recent history of this repository and records the freshness state on the owner's Mac on 2026-12-04. Nothing here was implemented; every count comes from the existing relation web and existing state files.

## Freshness state on 2026-12-04

Read from the main checkout (`/Users/jonghyeok/Lervo/lervo`, `main` at `ef43d7997`) with `lervo knowledge freshness status` and the files under `.lervo/state/knowledge/`.

| Source                     | Value                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document-staleness.json`  | Revision `a0f45240`, evaluated 2026-12-03 03:04:44 UTC: 1,745 documents, 277 evaluated, 141 current, 136 stale, 1,468 unevaluated                                                                                                       |
| Stale documents by area    | 66 `docs/decisions`, 21 `docs/evidence`, 1 `docs/research`, 22 `docs/specifications`, 8 `docs/roadmap`, 5 `docs/distribution`, 4 `docs/foundation`, 3 `docs/specs`, 2 `docs/architecture`, 2 `docs/product`, `AGENTS.md`, and one other |
| `document-lifecycle.json`  | `README.md` recorded at `a0f45240` with no reasons (current); `docs/architecture/system.md` suspect with `target_superseded` (ADR-0688 superseded by ADR-0694), resolution `provider`, assessed at `79265d06`                           |
| Freshness candidates       | 37 retained, created 2026-11-28 to 2026-12-03, 714,139 observed tokens: 305,175 for records and 408,964 for living documents                                                                                                            |
| Applied candidates         | 6, all decision records, 0 tokens each                                                                                                                                                                                                  |
| Living-document candidates | 10 rejected, 4 superseded, 2 suggested, 0 applied                                                                                                                                                                                       |
| Lervo debt                 | 9 entries, all `budget_exceeded`: `code-convention.md` (2), `ade-design-system.md` (1), `document-freshness.md` (3), ADR-0581 (2), ADR-0615 (1)                                                                                         |
| Budget 2026-12-03          | 121,544 of 150,000 tokens, 5 attempts, 1 verified                                                                                                                                                                                       |

The rejected candidates for `docs/specifications/knowledge/document-freshness.md`, a 7,005-byte document, observed 30,160, 30,584, and 42,841 tokens. The per-candidate bound is 30,000. How the tokens split between the document, the evidence bundle, and the cross-check was not measured.

## Document counts at `64f38b14d`

`git ls-files '*.md'` lists 1,852 documents. Records under the proposed default roots: 716 in `docs/decisions/`, 232 in `docs/evidence/`, 30 in `docs/research/`, 1 in `docs/migrations/`, and 2 in `.changes/`, for 981. The other 871 are living documents. The request estimated about 990 records; the measured count is 981.

## Method

Each replay ran `lervo knowledge web suspects --since <parent> --json` with CLI 0.82.0 in a detached worktree checked out at the change, so the relation web and the catalog describe that revision. The extractor is today's, not the one that ran at the time.

- Single commits: `75d4cad5b` (ADR-0687 accepted), `31540761f` (ADR-0694 retires the Hub), and `651c753d5` (AGENTS.md invariant 4).
- First-parent merges of `main` from 2026-11-24 09:52 to 2026-12-04 01:27 (+0900): 609 merges, each against its first parent. A merge stands in for one piece of work; one merge can span several turns and commits, so per-turn counts were not measured.

The proposed rules were applied to each result:

1. Drop records (the default record roots) and `docs/instructions/generated/`.
2. Keep the reasons `path_changed`, `path_removed`, `package_removed`, `command_removed`, `moved_target`, `target_superseded`, `superseded_in_part`, `target_amended`, and `amended`, on strong and header edges only.
3. Summary rule: a summary document is notified for a relative Markdown link (parsed with a regular expression from the file at that revision) to a document that is suspect for a structural reason, or to another summary document the merge changed. The summary set is derived at each merge as described in the next section.
4. Pointer edges: a `(document, target)` pair that raised `path_changed` three times without the document changing in the same merge is treated as confirmed three times and stops raising `path_changed`. This assumes the agent confirmed each such notice; no agent confirmed anything in the replay.

A notice counts as open when the merge did not also change the suspect document.

## Derived summary documents

At each merge, `lervo knowledge web stats` refreshed the relation web in the worktree checked out at that merge. A script read the web's strong `links_to` and `names_path` edges from each living document to other living Markdown documents and counted their distinct areas: the first two path segments under `docs/`, `apps/`, or `packages/`, the first segment elsewhere, and `.` for root files. A document with at least 4 areas is a summary.

- In all 597 merges that have both results, the set held the same 7 documents: `README.md` (8 areas), `AGENTS.md` (8), `docs/product/vision.md` (5), `docs/roadmap/v0.md` (5), `docs/roadmap/ade.md` (4), `docs/roadmap/operations/ci-cost-and-duration.md` (4), and `docs/specifications/execution.md` (4). Eleven merges have no summary result, because the second replay listed merges from `64f38b14d` instead of the moving `main`; they are left out.
- The set at #715 was rebuilt separately in a fresh worktree at `68e8b5419` and matched.
- At `64f38b14d`, `docs/foundation/pull-request-contract.md` also reaches 4 areas. It changed at 2026-12-04 02:39 (+0900), after the last replayed merge.
- On `main` at `7521307a2` (2026-12-04, after #1098 rewrote the README), the set has 8 documents: `AGENTS.md` (8 areas), `README.md` (5), `docs/roadmap/v0.md` (5), and five documents at exactly 4, with no margin: `docs/product/vision.md`, `docs/specifications/execution.md`, `docs/roadmap/ade.md`, `docs/roadmap/operations/ci-cost-and-duration.md`, and `docs/foundation/pull-request-contract.md`. The constant set of the replay window is therefore not a property of the criterion; ADR-0709 reports each entry and departure.
- Every count includes the document's own area. Without it, the window's set shrinks to `AGENTS.md`, `README.md`, `vision.md`, and `v0.md`: `execution.md` falls to 3 areas, so the #715 notice keeps its paths through `vision.md` and the superseded targets but loses the one through `execution.md`. On `main` at `7521307a2`, the set without the own area is `AGENTS.md`, `README.md`, and `v0.md`.
- `CLAUDE.md` links only `AGENTS.md`, and `docs/architecture/system.md` reaches 3 areas, so neither is a summary. With a threshold of 3, 19 documents qualify at `64f38b14d`; the replay did not measure notices at that threshold.

## Results

| Measure                                                             | Value                                    |
| ------------------------------------------------------------------- | ---------------------------------------- |
| Raw suspects from `web suspects` (609 merges)                       | 3,704, of which 1,951 (53%) were records |
| Merges that would notify at least one living document (597 merges)  | 195                                      |
| Documents notified per merge                                        | median 0, 90th percentile 3, maximum 110 |
| Notices removed by pointer edges (609 merges, earlier summary list) | 1,040                                    |
| Summary-rule notices that no other rule raised                      | 8, in 3 merges                           |

The notice counts do not apply the rule that a restating header line is not new; the maximum of 110 is #409, which that rule removes.

Strong reasons before pointer edges: `path_changed` 970, `target_amended` 643, `target_superseded` 32, `amended` 19, `path_removed` 10. 609 notices had `target_amended` as their only reason, in 73 merges. Most pointer-edge removals were `docs/foundation/code-convention.md`, which names `scripts/code-convention-reviews.json`, the long-module review registry that most merges change.

The largest merges:

- #409 (`2f25c7787`, 110 documents): Lervo Knowledge commits that only inserted `Amended by` reverse header lines into 64 decision records. Every notice was `target_amended`. ADR-0709 treats such restating header lines as not new, so this merge notifies nothing.
- #880 (`a7f2ba018`, 52 documents in the first replay): ADR-0694 retired the Hub. 13 living documents were `target_superseded` through ADR-0688, 2 were summary-rule notices, and the rest were mostly `target_amended` through ADR-0687, ADR-0466, ADR-0467, ADR-0469, ADR-0473, and ADR-0692.
- #380 (`91cf6c3d0`, 51 documents): ADR-0631 was added; 55 `target_amended` notices and 12 `path_changed` notices on release metadata files.

Whether each `target_amended` notice described a real need to edit was not judged. ADR-0709 makes them informational for that reason.

## README.md

With the derived summary set, the replay names `README.md` at three merges, and the single-commit replays add the rest.

- **#715 (`68e8b5419`), 2026-11-29 21:37 (+0900).** ADR-0673 removes Discord and makes the ADE the reference surface. The merge edits the summary documents `vision.md` and `execution.md`, which README lines 3 and 18 link, and `agent-organization.md` and `hub-and-nodes.md` become `target_superseded` (ADR-0394, ADR-0382, and ADR-0383 superseded by ADR-0673), which README lines 20 and 22 link.
- **`75d4cad5b`, 2026-11-30 16:29.** ADR-0687 is accepted. Today's web finds no suspect: the record's `Changes: [AGENTS.md invariant 4]` line is outside the header grammar, and a status change is not a new declaration.
- **`31540761f` in #880 (`a7f2ba018`), 2026-12-01 18:30.** ADR-0694 makes `system.md:23` and `hub-and-nodes.md:9` `target_superseded`, and README lines 3 and 22 link them. The commit alone makes 39 living documents suspect.
- **`651c753d5` in #993 (`9186c2cc7`), 2026-12-03 13:23.** The single commit makes no document suspect. AGENTS.md, a summary document, changed, and README line 26 links it.

The first replay, with a hand-listed summary set, also named `README.md` at #613 and #820 because `system.md` changed. `system.md` is not a derived summary, so those two notices are gone.

The owner raised the README on 2026-12-03 (`pli_3ecb9e03` at 23:42 UTC, `pli_883a8cfc` at 23:44 UTC), and pull request #1098 opened at 23:47 UTC. Its description lists what was wrong: the v0 roadmap link, the retired Hub, the statement that repository files are the source of truth, and the missing ADE, agent team, and knowledge store. The design would have raised the ADE and Hub statements at #715 and #880, and the source-of-truth statement at #993, or at `75d4cad5b` with the new acceptance and `Changes:` rules. The v0 roadmap emphasis and the install steps had no connection to any change in the window.

## Living documents without code edges

The same script counted living documents with at least one strong edge to a non-Markdown path, a package, or a command. At `64f38b14d`, 277 of 866 have one and 589 do not; on `main` at `7521307a2`, 280 of 868 have one and 588 do not. Code changes reach only the first group directly. ADR-0709 reports the second group as one aggregate `document_unconnected` finding with its count and at most 8 paths.

## Link definitions

The summary set above uses strong `links_to` and `names_path` edges. The replay's summary rule, which runs on stored suspect results without a per-merge web, found links with a regular expression over Markdown link syntax. The two differ for a document named only by a backticked path. Bora checked the README lines that the #715, #880, and #993 notices rely on, and they are Markdown links that both methods find. ADR-0709 defines a link as the web edge for both uses.

## Not measured

- The commit gate's lookup time against the stored web. One full web refresh in this worktree took 434 ms for 1,852 documents (`durationMs` of `lervo knowledge web suspects`).
- Per-turn notice counts and how often agents would confirm rather than edit.
- The token split inside rejected candidates.
