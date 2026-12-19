# ADR-0716: Check living documents at the commit and turn that change what they name

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md), [ADR-0464](../0464-report-document-drift-and-historical-documents.md), [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md), [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md) (a second reason a `Stop` blocks once)
Related: [ADR-0631](../links/0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)
Evidence: [Replay of change-time freshness checks](../../../../evidence/quality/document-freshness-change-gate-replay.md)

## Context

Lervo evaluates every tracked Markdown document in the background and asks a provider to correct the stale ones. On the owner's Mac this fell behind and spent its budget on documents that should not change. The evidence document records the sources; on 2026-12-04 they showed:

- 88 of the 136 stale documents in the last staleness report (revision `a0f45240`) were records, and 1,468 documents were unevaluated.
- The 37 retained candidates observed 714,139 provider tokens, 305,175 for records, and none for a living document was applied. All 9 Lervo debt entries were `budget_exceeded`.
- `README.md` was never a finding. It still described the retired Hub, called repository files the source of truth, and omitted the ADE until the owner noticed (`pli_3ecb9e03`, `pli_883a8cfc`).

Three causes are in Lervo:

1. **Records are treated as living documents.** A decision record or evidence document states what was decided or observed on its date; a later change makes it older, not wrong. The ADR-0464 historical classifier knows only `docs/archive/`, front matter, and banners.
2. **Detection is detached from the change.** Findings come from the ADR-0464 report, which compares each document with its own last commit long after the agent that made the change has left.
3. **The relation web cannot see summaries.** `README.md` links documents and names almost no code. A change to a linked document does not reach it, and the header grammar ignores `Changes:`, which ADR-0687 used for AGENTS.md invariant 4.

The owner asked for this redesign (`pli_743215ea`) and corrected it (`pli_b710d608`): rely on no pull request or GitHub, and have the turn's agent fix the documents at the commit and turn end Lervo already observes.

## Decision

### 1. Document kinds

- **Record**: under `documentFreshness.recordRoots`, by default `docs/decisions/`, `docs/adr/`, `docs/evidence/`, `docs/research/`, `docs/migrations/`, and `.changes/`. A record is never suspect, notified, or sent to a provider. Link lint still warns, ADR-0631 still adds reverse header lines, and its header can make living documents suspect.
- **Historical**: the ADR-0464 classifier, or a superseded `Status:`.
- **Tool-generated**: [ADR-0473](../0473-publish-knowledge-within-its-write-scope-and-never-rewrite-a-tool-generated-document.md). Its tool owns its bytes.
- **Living**: every other tracked Markdown document, including skills. Sections 2 to 5 apply.
- **Summary**: a living document whose strong links reach living documents in at least `documentFreshness.summaryMinimumAreas` areas (default 4). An area is the first two path segments under `docs/`, `apps/`, or `packages/` (such as `docs/specifications`), the first segment elsewhere, and `.` for root files; the document's own area counts. Lervo derives the set from the relation web at each revision, and no one lists documents. Entering or leaving the set is reported (section 6).

At `64f38b14d` this repository has 1,852 tracked Markdown documents: 981 records and 871 living documents.

### 2. Suspicion by connection

A living document becomes suspect only through a relation web edge to something a change touched, the paths one commit or turn added, modified, deleted, or renamed; no provider decides it. The existing reasons of `relationSuspectsFor` apply to strong and header edges:

- the document names a path strongly, and the change modifies, deletes, or moves it, or a directory the document is about (`path_changed`, `path_removed`, `moved_target`);
- the document names a package or command the change removes (`package_removed`, `command_removed`);
- a header in the change newly supersedes, supersedes in part, or amends a document it links, or amends the document itself (`target_superseded`, `superseded_in_part`, `target_amended`, `amended`).

Weak edges, such as a bare `ADR-NNNN` mention, reach no agent; the lifecycle resolves them deterministically (ADR-0562). Four rules are new:

- **Acceptance declares again.** When a record's `Status:` becomes `accepted`, its header targets reach documents as if newly declared.
- **`Changes:` and `Contract:` are amend edges.** The header grammar reads both as outgoing `amends`.
- **Summary rule.** Here and in section 1, a link is a strong `links_to` or `names_path` edge to a living Markdown document. A summary document is also suspect when a document it links becomes suspect for a structural reason (superseded in full or in part, amended, removed, moved, or a package or command removed), or when the change edits another summary document it links. A code change under a linked document does not reach it.
- **Pointer edges.** After an agent confirms a document for the same changed target three times in a row, that edge raises only removal and move reasons, until an edit to the line naming the target.

A header line that restates what the other record already declares, such as an ADR-0631 `Amended by` line, is not new and makes nothing suspect.

`target_amended` is informational: it appears in the notice but neither blocks a `Stop` nor reaches a provider, because only the amendment's author knows which parts changed. A record that changes a living document names it in `Amends:`, which raises `amended`.

Code changes reach few living documents directly: on `main` at `7521307a2`, 280 of 868 have a strong edge outside Markdown. The other 588 are reached only by header reasons, the summary rule, and link lint. Lint reports them as one `document_unconnected` finding with the count and at most 8 paths, never one per document, and no provider watches them.

### 3. Commit gate

`lervo knowledge gate --action commit` gains a freshness check at the two points rule acknowledgement uses (ADR-0687): Lervo's `pre-commit` hook and the provider pre-tool hook on `git commit`. Where the hook path belongs to the user, the provider hook is the only commit point (owner rule `rule_9e8793dd`).

- **Input.** The staged paths the gate already lists (at most 256) and the stored web's inbound edges for them and their directories. No extractor or other Git command runs, and a staged living document counts as updated. Header reasons need staged headers, so the turn end handles them and rechecks documents changed since the web was built.
- **Output.** The gate never holds a commit. It records the suspicions and prints them to stderr, which the agent reads in its command output.
- **Bound.** 500 ms inside the hook's two-second watchdog. When the web is missing or unreadable, or the bound passes, the gate records `freshness_gate_unchecked` and prints one line saying so; the turn-end gate or the resident checks that commit.

An illustrative message:

```text
Lervo: this commit changes what 2 living documents name. Update them in this work, or confirm each still holds.
  docs/specifications/execution.md:40  names packages/adapter-codex/, which this commit removes
  README.md:18  links docs/specifications/execution.md, which this commit makes suspect
  lervo knowledge freshness confirm <path>  ·  lervo knowledge freshness suspects
```

Agents often commit code before documents, and a person's commit must not wait on documents.

### 4. Turn-end gate

At a managed session's `Stop`, Lervo refreshes the web incrementally and looks up suspicions for the paths the turn authored since its prepared revision, committed or not, by the rule declarations use (`turnAuthoredFiles`). A merge of other work adds nothing; its own turn checked it.

A suspicion is settled when the document is **updated** (its bytes changed in this turn or earlier in the same work) or **confirmed**. `lervo knowledge freshness confirm <path>` records the agent's statement that the document still holds, bound to its session and the document hash.

- When suspicions other than `target_amended` remain open, the first `Stop` blocks once. The reason lists at most 8 documents, summary documents first, and counts the rest. A reconciliation block joins the same message, so a turn blocks at most once.
- The second `Stop` (`stop_hook_active`) lets the turn end. Open suspicions become `unresolved` and are bound to the work record when the session has one.
- An unresolved suspicion stays with its open work for at most 24 hours, and the work's next turn receives it in its delta context. Then it enters the background queue of section 5.
- `lervo terminal declare` refuses `canonical_sources_current` while the turn has open suspicions and names them.
- The declaration's check records nothing, so before `Stop` the turn's suspicions are not in the store. When the document has no recorded open suspicion, `confirm` checks the calling session's open turn the same way and records the turn's suspicion of that document already confirmed. The declaration and the turn end then read that confirmation. The entry carries no session digest and no checked commits, so neither the second `Stop` nor the next turn's delta reads it as a turn end, and the resident still checks the turn's commits. A turn change that cannot be checked fails `confirm` with its reason code.

ADR-0700 lets only the overlap check refuse a turn's end. This block concerns the turn's own change, not leftover work; without it, an agent that commits and stops never sees what it made suspect.

The resident computes suspicions when HEAD advances with commits no turn end checked, such as commits by people, `unmanaged` sessions, turns that never reached `Stop`, and merges from other machines. They enter the background queue at once, with a notice. No step reads GitHub or a pull request; the inputs are local Git, Lervo's hooks, and the Lervo store.

### 5. Where the provider budget goes

The freshness stage reads its findings from the suspicion queue instead of the ADR-0464 staleness report. A provider call is made only for:

1. suspicions a turn left unresolved, after their work's grace period;
2. suspicions from commits no turn end checked;
3. `markdown_link_target_missing` and `entrypoint_reference_missing` findings in living documents.

No provider call is made for records, historical or tool-generated documents, weak-only or `target_amended` suspicions, pointer edges, unconnected documents, the cadence sweep, or reverse header lines. Admission keeps the ADR-0463 order (safety, entrypoint, canonical, other), counts summary documents as entrypoints, and keeps its budgets: 3 candidates per cycle, 30,000 tokens per candidate, and 150,000 tokens per day.

The evidence bundle carries the diff of the change that raised the suspicion, limited to the paths it names, not every change since the document's last commit.

On activation, open record candidates become `superseded` with `document_kind_record`, and record debt and holds clear.

### 6. Notices when something stops

Lervo never reports a check it could not finish as passed (owner rule `rule_71ba2fb3`). No notice asks the owner to act.

- **A gate could not check.** A line at the commit and in the `Stop` reason, such as "Lervo could not check documents for commit `<sha>` (`relation_web_missing`)". The turn end, else the resident, checks it.
- **A turn ended with open suspicions.** The work's result line and the next turn's delta: "README.md is still suspect (links docs/architecture/system.md)". After the grace period it enters the queue.
- **A background candidate is held.** A Lervo debt line with the document, the work and agent that left it, the reason, and the retry time, with ADR-0561 backoff.
- **The summary set changed.** The turn end or the resident names each document the change moves into or out of the set, such as "README.md leaves the summary set (3 areas, needs 4)". `lervo knowledge freshness status` lists the set with each document's margin.
- **The stage stalled** (queue not empty, no cycle for 6 hours). A stop-ledger entry (ADR-0562 section 3) and a health line with the cause and the next command, owned by the resident's host.

### 7. Events and state

- `document.freshness.suspicion.recorded`: `suspicionSetId` (`kfsus_` plus 24 hex), `enforcementPoint` (`commit_gate`, `turn_end`, `resident`), `changeDigest`, up to 64 `documents[]` of `{ documentPath, reasons[], line, target, via }`, `truncatedCount`, `workId` or null, `occurredAt`.
- `document.freshness.suspicion.settled`: `suspicionSetId`, `documentPath`, `settlement` (`updated`, `confirmed`, `unresolved`, `queued`, `superseded`), `documentHash`, `occurredAt`.
- `document.freshness.summary_set.changed`: `added[]` and `removed[]` of `{ documentPath, areas }`, `revision`, `occurredAt`.
- `document.freshness.gate.unchecked`: `enforcementPoint`, `changeDigest`, `reasonCode` (`relation_web_missing`, `relation_web_stale` when the turn end cannot refresh the web, `deadline_exceeded`, `store_unavailable`), `occurredAt`.

Payloads never hold document or diff text. `unchecked` claims nothing, `unresolved` means the agent left the suspicion, and `confirmed` is the agent's unverified statement. The events join the next event schema once its readers ship (ADR-0332). Suspicion sets are private state under `.lervo/state/knowledge/freshness-suspicions/`, rebuildable from the events.

### 8. Where today's README would have been caught

The evidence document replays the relation web on commits and merges of `main`, deriving the summary set at each merge.

- **#715, 2026-11-29 21:37 (+0900).** ADR-0673 makes the ADE the reference surface. The merge edits the summary documents `vision.md` and `execution.md` and supersedes targets of `agent-organization.md` and `hub-and-nodes.md`, which README lines 3, 18, 20, and 22 link.
- **#880, 2026-12-01.** ADR-0694 supersedes ADR-0688, so `system.md` and `hub-and-nodes.md` (README lines 3 and 22) are suspect at the turn end.
- **#993, 2026-12-03.** The summary document AGENTS.md changes (README line 26). ADR-0687's acceptance on 2026-11-30 reaches the same line only through the new acceptance and `Changes:` rules.

The first notice would have reached the agent of #715, four and a half days before #1098 opened. The v0 roadmap emphasis and install steps had no connection to a change, so nothing catches them.

## Consequences

- Provider spend moves from every document to what turns leave unresolved. Of 597 replayed merges, 195 would notify; the median notifies none and the 90th percentile 3.
- Agents fix documents in the turn that caused the drift, at the cost of at most one blocked `Stop`.
- The summary set moves with links. On `main` at `7521307a2`, README has 5 areas and `vision.md` and `execution.md` have exactly 4, so one removed link would drop the #715 path; section 6 reports that.
- Records keep broken links as warnings and change for freshness only by reverse header lines.
- Pointer edges learn only from confirmations, which nobody verifies.

## Delivery after acceptance

1. Document kinds, the finding source, the header grammar, the summary set and rule, and pointer edges.
2. The commit gate and `lervo knowledge freshness suspects|confirm`.
3. The turn-end gate, the declaration check, and the ADE coordination "Reconciliation" text.
4. Unchecked commits, the stop notices, and the specifications.

## Verification

Fixtures:

- The section 8 cases and the replay's notice counts.
- A commit adds a record whose `Supersedes:` replaces a record a living document links: the commit gate lists nothing for that header, and the turn end lists the document.
- A commit whose README edit leaves 3 areas: the commit gate says nothing about the set, and the turn end reports the departure.
- An `unmanaged` session commits a `Supersedes:` record through the `pre-commit` hook: the resident records `suspicion.recorded` (`resident`) for each living document linking the superseded record.
- A `docs/product` document that links three other areas and one `docs/product` document is a summary at threshold 4.
- A summary document that names another only by a backticked path gets the same answer in the set and in the summary rule.
- A turn commits a change that makes a living document suspect, and no `Stop` has run: `confirm` without the turn finds nothing, `confirm` with the turn records the document confirmed, and the declaration and the first `Stop` then name nothing.

After activation, no record is in findings, candidates, debt, or holds. For 7 days, report notices per turn, confirmations, unresolved suspicions, and provider tokens per applied change.
