# ADR-0709: Check living documents at the commit and turn that change what they name

Status: `proposed`
Decision date: 2026-12-04
Amends, once accepted: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md), [ADR-0464](../0464-report-document-drift-and-historical-documents.md), [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md), [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md) (a second reason a `Stop` blocks once)
Related: [ADR-0631](../links/0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md), [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)
Evidence: [Replay of change-time freshness checks](../../../../evidence/quality/document-freshness-change-gate-replay.md)

## Context

Lervo evaluates every tracked Markdown document in the background and asks a provider to correct the stale ones. On the owner's Mac this fell behind and spent its budget on documents that should not change. These figures were read on 2026-12-04 from `lervo knowledge freshness status` and `.lervo/state/knowledge/` in the main checkout.

- The last staleness report (2026-12-03 03:04 UTC, revision `a0f45240`) counted 1,745 documents: 277 evaluated, 136 stale, and 1,468 unevaluated. 88 of the 136 stale documents were records: 66 decision records, 21 evidence documents, and 1 research note.
- The 37 retained candidates (2026-11-28 to 2026-12-03) observed 714,139 provider tokens, 305,175 for records. None for a living document was applied; the 6 applied were token-free reverse header lines in records.
- All 9 Lervo debt entries were `budget_exceeded`, and 3 were decision records. On 2026-12-03, 5 attempts spent 121,544 of the 150,000-token daily budget and verified 1 candidate.
- `README.md` was never a finding; the ADR-0562 lifecycle, which does not feed freshness, assessed it as current at `a0f45240`. It still described the retired Hub, called repository files the source of truth, and omitted the ADE. Pull request #1098 rewrites it after the owner noticed (`pli_3ecb9e03`, `pli_883a8cfc`).

Three causes are in Lervo:

1. **Records are treated as living documents.** A decision record or evidence document states what was decided or observed on its date; a later change makes it older, not wrong. The ADR-0464 historical classifier knows only `docs/archive/`, front matter, and banners.
2. **Detection is detached from the change.** Findings come from the ADR-0464 report, which compares each document with its own last commit long after the agent that made the change has left.
3. **The relation web cannot see summaries.** `README.md` links documents and names almost no code. A change to a linked document does not reach it, and the header grammar ignores `Changes:`, which ADR-0687 used for AGENTS.md invariant 4.

The owner asked for this redesign (`pli_743215ea`) and corrected its third point (`pli_b710d608`): rely on no pull request and no GitHub, use the turn end and the commit that Lervo already observes, and have the turn's agent fix the documents in the same work.

## Decision

### 1. Document kinds

- **Record**: under `documentFreshness.recordRoots`, by default `docs/decisions/`, `docs/adr/`, `docs/evidence/`, `docs/research/`, `docs/migrations/`, and `.changes/`. A record is never suspect, never in a notice, and never sent to a provider. Link lint still warns, ADR-0631 still adds reverse header lines, and a record's header can make living documents suspect.
- **Historical**: the ADR-0464 classifier, or a superseded `Status:`.
- **Tool-generated**: [ADR-0473](../0473-publish-knowledge-within-its-write-scope-and-never-rewrite-a-tool-generated-document.md). Its tool owns its bytes.
- **Living**: every other tracked Markdown document, including skills. Sections 2 to 5 apply.
- **Summary**: a living document whose strong links reach living documents in at least `documentFreshness.summaryMinimumAreas` areas (default 4). An area is the first two path segments under `docs/`, `apps/`, or `packages/` (such as `docs/specifications`), the first segment elsewhere, and `.` for root files. Lervo derives the set from the relation web at each revision; no one lists documents.

At `64f38b14d` this repository has 1,852 tracked Markdown documents: 981 records (716 decision records, 232 evidence documents, 30 research notes, 1 migration note, 2 change notes) and 871 living documents.

### 2. Suspicion by connection

A living document becomes suspect only through a relation web edge to something a change touched; no provider decides it. A change is the set of paths one commit, or one turn, added, modified, deleted, or renamed. The existing reasons of `relationSuspectsFor` apply to strong and header edges:

- the document names a path strongly, and the change modifies, deletes, or moves it, or a directory the document is about (`path_changed`, `path_removed`, `moved_target`);
- the document names a package or command the change removes (`package_removed`, `command_removed`);
- a header in the change newly supersedes, supersedes in part, or amends a document it links, or amends the document itself (`target_superseded`, `superseded_in_part`, `target_amended`, `amended`).

Weak edges, such as a bare `ADR-NNNN` mention, reach no agent; the lifecycle resolves them deterministically (ADR-0562). Four rules are new:

- **Acceptance declares again.** When a record's `Status:` becomes `accepted`, its header targets reach documents as if newly declared.
- **`Changes:` and `Contract:` are amend edges.** The header grammar reads both as outgoing `amends`.
- **Summary rule.** A summary document is also suspect when a document it links becomes suspect for a structural reason (superseded in full or in part, amended, removed, moved, or a package or command removed), or when the change edits another summary document it links. A code change under a linked document does not reach it.
- **Pointer edges.** After an agent confirms a document for the same changed target three times in a row, that edge raises only removal and move reasons, until an edit to the line naming the target. In the replay, pointer edges removed 1,040 notices, most for `docs/foundation/code-convention.md`, which names the review registry that most merges change.

A header line that restates what the other record already declares, such as an ADR-0631 `Amended by` line, is not new and makes nothing suspect.

`target_amended` is informational: an amendment of a linked record reaches the agent in the notice, but it neither blocks a `Stop` nor reaches a provider, because only the amendment's author knows which parts changed. A record that changes a living document says so with `Amends:`, which raises `amended` on that document.

Lint warns `document_unconnected` for a living document with no edge outside Markdown that is not a summary; no provider watches it.

### 3. Commit gate

`lervo knowledge gate --action commit` gains a freshness check at the two points rule acknowledgement uses (ADR-0687): Lervo's `pre-commit` hook and the provider pre-tool hook on `git commit`. Where the hook path belongs to the user, the provider hook is the only commit point (owner rule `rule_9e8793dd`).

- **Input.** The staged paths the gate already lists (at most 256) and the stored web's inbound edges for them and their directories. No extractor and no other Git command runs. A staged living document counts as updated.
- **Output.** The gate never holds a commit for freshness. It prints the suspicions to stderr, which the agent reads in its command output, and records them.
- **Bound.** 500 ms inside the hook's two-second watchdog. When the web is missing or older than the staged documents, or the bound passes, the gate records `freshness_gate_unchecked` and prints one line saying so; the turn-end gate or the resident checks that commit.

```text
Lervo: this commit changes what 2 living documents name. Update them in this work, or confirm each still holds.
  docs/architecture/system.md:23  links ADR-0688, which this commit supersedes (ADR-0694)
  README.md:22  links docs/architecture/system/hub-and-nodes.md, which this commit makes suspect
  lervo knowledge freshness confirm <path>  ·  lervo knowledge freshness suspects
```

A commit never holds: agents often commit code before documents, and a person's commit must not wait on documents.

### 4. Turn-end gate

At a managed session's `Stop`, Lervo refreshes the web incrementally (a full refresh of 1,852 documents took 434 ms on the owner's Mac) and looks up suspicions for the paths the turn authored since its prepared revision, committed or not, by the rule declarations use (`turnAuthoredFiles`). A merge of other work adds nothing; that work was checked in its own turn.

A suspicion is settled when the document is **updated** (its bytes changed in this turn or earlier in the same work) or **confirmed**. `lervo knowledge freshness confirm <path>` records the agent's statement that the document still holds for this change, bound to its session and the document hash.

- When suspicions other than `target_amended` remain open, the first `Stop` blocks once. The reason lists at most 8 documents, summary documents first, and counts the rest. When the conversation's reconciliation also blocks, both go into one message, so a turn still blocks at most once.
- The second `Stop` (`stop_hook_active`) lets the turn end. Open suspicions become `unresolved` and are bound to the work record when the session has one.
- An unresolved suspicion stays with its open work for at most 24 hours, and the work's next turn receives it in its delta context. Then it enters the background queue of section 5.
- `lervo terminal declare` refuses `canonical_sources_current` while the turn has open suspicions and names them.

ADR-0700 lets only the overlap check refuse the end of a turn. This block concerns the turn's own change, not leftover work, and costs at most one round per turn. Without it, an agent that commits and ends its turn never sees what its change made suspect.

Outside managed turns, the resident computes suspicions when HEAD advances with commits no gate checked, such as commits by people, `unmanaged` sessions, and merges from other machines. They enter the background queue at once, with an informational notice. No step reads GitHub or a pull request; the inputs are the local Git repository, Lervo's hooks, and the Lervo store.

### 5. Where the provider budget goes

The freshness stage reads its findings from the suspicion queue instead of the ADR-0464 staleness report. A provider call is made only for:

1. suspicions a turn left unresolved, after their work's grace period;
2. suspicions from commits no gate checked;
3. `markdown_link_target_missing` and `entrypoint_reference_missing` findings in living documents.

No provider call is made for records, historical or tool-generated documents, weak-only or `target_amended` suspicions, pointer edges, unconnected documents, the cadence sweep, or reverse header lines. Admission keeps the ADR-0463 order (safety, entrypoint, canonical, other), counts summary documents as entrypoints, and keeps its budgets: 3 candidates per cycle, 30,000 tokens per candidate, and 150,000 tokens per day.

The evidence bundle carries the diff of the change that raised the suspicion, limited to the paths it names, instead of every connected-path change since the document's last commit.

On activation, record findings leave the queue: their open candidates become `superseded` with `document_kind_record`, and their debt entries and holds clear.

### 6. Notices when something stops

Lervo never reports a check it could not finish as passed (owner rule `rule_71ba2fb3`). No notice asks the owner to act.

- **A gate could not check.** A stderr line at the commit and a line in the `Stop` reason: "Lervo could not check documents for commit `<sha>` (`relation_web_stale`)". The turn-end gate, else the resident, checks it.
- **A turn ended with open suspicions.** The work's result line and the next turn's delta: "README.md is still suspect (links docs/architecture/system.md)". After the grace period it enters the queue.
- **A background candidate is held.** A Lervo debt line with the document, the work and agent that left it, the reason, and the retry time, with [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) backoff.
- **The stage stalled** (queue not empty, no cycle for 6 hours). A stop-ledger entry (ADR-0562 section 3) and a health line with the cause and the next command, owned by the resident's host.

The last item closes the silent stop that `pli_883a8cfc` found: no cycle for 20 hours and no health line.

### 7. Events and state

- `document.freshness.suspicion.recorded`: `suspicionSetId` (`kfsus_` plus 24 hex), `enforcementPoint` (`commit_gate`, `turn_end`, `resident`), `changeDigest`, up to 64 `documents[]` of `{ documentPath, reasons[], line, target, via }`, `truncatedCount`, `workId` or null, `occurredAt`.
- `document.freshness.suspicion.settled`: `suspicionSetId`, `documentPath`, `settlement` (`updated`, `confirmed`, `unresolved`, `queued`, `superseded`), `documentHash`, `occurredAt`.
- `document.freshness.gate.unchecked`: `enforcementPoint`, `changeDigest`, `reasonCode` (`relation_web_missing`, `relation_web_stale`, `deadline_exceeded`, `store_unavailable`), `occurredAt`.

Payloads hold relative paths, codes, hashes, and identifiers, never document or diff text. `unchecked` claims nothing; `unresolved` means the agent saw the suspicion and left it; `confirmed` is the agent's unverified statement. The events join the next event schema once its readers ship (ADR-0332). Suspicion sets are private state under `.lervo/state/knowledge/freshness-suspicions/`, rebuildable from the events.

### 8. Where today's README would have been caught

The evidence document's replay ran the relation web of CLI 0.82.0 on commits and first-parent merges of `main`, deriving the summary set at each merge; it held the same 7 documents, `README.md` among them.

- **#715, 2026-11-29 21:37 (+0900).** ADR-0673 makes the ADE the reference surface. It edits the summary documents `vision.md` and `execution.md` and supersedes targets of `agent-organization.md` and `hub-and-nodes.md`; README lines 3, 18, 20, and 22 link them.
- **`75d4cad5b`, 2026-11-30 16:29.** ADR-0687 is accepted with `Changes: AGENTS.md invariant 4`. Only the new acceptance and `Changes:` rules reach README line 26, which links AGENTS.md; today's web finds nothing.
- **`31540761f` (#880), 2026-12-01 18:30.** ADR-0694 supersedes ADR-0688, so `system.md:23` and `hub-and-nodes.md:9` are suspect; README lines 3 and 22 link them.
- **`651c753d5` (#993), 2026-12-03 13:23.** AGENTS.md invariant 4 changes, a linked summary document (README line 26).

The first notice would have reached the agent of #715, about four and a half days before #1098 opened. The v0 roadmap emphasis and the install steps had no connection to a change, so this design would not catch them.

## Consequences

- Provider spend moves from every document to what turns leave unresolved. In the replay of 597 merges, 195 would have notified anything; the median merge notified no document and the 90th percentile notified 3.
- Agents fix documents in the turn that caused the drift, at the cost of at most one blocked `Stop`.
- Records keep broken links as warnings and change for freshness only by reverse header lines.
- Pointer edges learn only from confirmations, which nobody verifies.
- A missing or stale web costs the commit check, not the turn-end check.

## Delivery after acceptance

1. Document kinds, the finding source, the header grammar, the summary rule, and pointer edges.
2. The commit gate and `lervo knowledge freshness suspects|confirm`.
3. The turn-end gate, the declaration check, and the ADE coordination "Reconciliation" text.
4. The resident check of unchecked commits, the stall notice, and the freshness and attention specifications.

## Verification

- Fixtures reproduce section 8 and the replay's notice counts.
- After activation, no record is in findings, candidates, debt, or holds.
- For 7 days, report notices per turn, confirmations, unresolved suspicions, and provider tokens per applied change.
