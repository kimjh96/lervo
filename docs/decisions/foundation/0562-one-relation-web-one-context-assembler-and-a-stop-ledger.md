# ADR-0562: One relation web, one context assembler, and a stop ledger for the core loop

Status: `accepted`
Decision date: 2026-11-02
Amends: [ADR-0551 document link web](../knowledge/documents/links/0551-measure-the-document-link-web-deterministically.md), [ADR-0552 governing canon](../execution/grounding/0552-check-changes-against-the-canon-that-names-them.md), [ADR-0463 document freshness](../knowledge/documents/0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md), [ADR-0550 Find measurement](../execution/grounding/0550-measure-find-on-terminal-turns-and-replay-past-changes.md), [ADR-0556 governing preference](../execution/grounding/0556-rank-canonical-documents-that-name-the-task-paths-first.md)
Amended by: [ADR-0631](../knowledge/documents/links/0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md), [ADR-0645](../execution/providers/hooks/0645-answer-an-unserved-prompt-from-the-cached-base.md) (the unreachable-host record becomes `terminal.context.base_delivered`)
Amended by: [ADR-0921](../knowledge/maintenance/cycle-observation/0921-show-what-a-failed-verification-command-printed.md) (a verification stop also shows what its command printed)
Amended by: [ADR-0716](../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md)
Related: [ADR-0560 core hardening](0560-remove-unused-subsystems-to-harden-the-core.md), [ADR-0561 decide without the owner](0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0052 knowledge graph](../knowledge/semantics/0052-rebuildable-explicit-knowledge-graph.md)

## Context

The owner directed on 2026-11-02 that Know, Find, Connect, Do, Collaborate, and Surface run as one loop over one verified relation web, fast and token-lean, without the owner as a step. A survey on 2026-11-02 of the code and the Mac host's state found that the parts exist but do not form a loop:

- **Relations are computed many times, each partially.** The link web (ADR-0551), the governing index (ADR-0552), staleness connected paths, freshness supersession, reference lint, and the Hub knowledge graph each re-read Markdown and run the shared reference extractor with different filters. Only `Amends:` headers are parsed. `Supersedes:`, `Superseded by:`, and `Status:` lines in ADRs are not, so a superseded ADR still governs paths and ranks in Find. Package names, CLI commands, and bare `ADR-NNNN` mentions are not modelled at all.
- **Find misses what changed.** ADR-0560 removed 607 files. The governing index names 3 of them, through 2 documents, while 30 documents still describe removed packages and commands by name.
- **Lifecycle covers a seventh of the documents.** Of 1,738 documents, 222 have been evaluated for staleness and 1,516 never have, because staleness counts only strong references to non-Markdown paths, and only 254 of 1,263 canonical documents name a code path. 107 amendments have no backlink and 152 canonical documents have no inbound link. ADR-0551 measures these and defers repair; no repair path exists.
- **Stops have no owner.** The Mac reports shiflo `knowledge_verification_failed` (27 days), plen `knowledge_semantic_review_rejected` (22 days), and digimon `document_directory_file_capacity_exceeded` (23 days), but the convergence lease for all three moved to the WSL host weeks ago. The Mac never retries them and keeps repeating them. Transient snapshot races are reported like stops. The failing verification command of the Mac lervo stop is not surfaced.
- **The knowledge host is busy doing the same work again.** The freshness cycle fence hashes `git status` of the whole tree, so every edit reruns full lint, staleness, and `git grep`. 71 cycles in one log window admitted nothing. Health prefetch rehashes every Markdown file of 7 repositories every 5 minutes.
- **Context delivery is seven assemblers and none measures use.** The terminal compact path never loads documents, resends the same owner rules and health blocks every turn, drops rules "omitted for space" because rule conditions get no task paths, and has no session-start or compaction hook. Only managed runs record `context.injected`; the last was on 2026-09-08 on the Mac. The prompt hook runs storage opens, event-chain checks, a snapshot walk, and health reads synchronously: p95 is 2.2 s by stage timers and about 3 to 4 s end to end.

## Decision

### 1. One relation web

Each checkout has one rebuildable relation web, `.lervo/state/relation-web.sqlite`, written only by the resident knowledge host. It is a projection (invariant 4): Markdown, repository state, and events stay canonical.

- **Nodes:** documents (with taxonomy role), ADR numbers as aliases of documents, files and directories, packages, CLI commands, owner rules, turns, and stops.
- **Edges**, each with evidence `{extractor version, source document, line, strength, observed revision}`: `links_to`; `names_path` (strong or weak, replacing both the governing relation and staleness connected paths); `names_package`; `names_command`; `names_adr`; the ADR header grammar `amends`, `supersedes`, `supersedes_part`, `part_of`, `related`; lineage `moved_to`, `split_into`, `merged_into`, `retired`; `scoped_to` (rule to paths); and turn usage `selected`, `injected`, `used`.
- **One extraction pass** per changed document, keyed by content hash and extractor version.
- **Reverse lookup on change.** A HEAD or worktree change maps changed and deleted paths, their directories, their packages, and their commands to the documents that name them, plus the supersession and amendment closure. That set is the suspect set the lifecycle consumes.
- The link web and governing index files remain for one release as views of the web. Staleness, freshness, reference lint, governance, and governing preference read the web. The Hub knowledge graph keeps only usage edges, copied from the web, and drops its dead `knowledge.*` branches.

### 2. Document lifecycle

Every document has one lifecycle state in the web: `current`, `suspect` (with reason), `refreshed`, `superseded`, `partially_superseded`, `archived`, or `retired`.

- Suspect reasons: a named path changed or was removed, a named package or command was removed, a linked target was superseded, amended, or moved, or a cadence sweep reached a document with no edges (a fixed number per day, so every document is evaluated within a bounded period).
- Resolution is deterministic first: if the change touched nothing the document names, the document returns to `current` with an assessed revision and no provider spend. Only the remainder goes to the freshness provider path of ADR-0463 and ADR-0561.
- A `Status:` line of `superseded` makes a document historical: it leaves the governing index, default Find, and orphan counts. `partially_superseded` stays current with its superseded part noted.
- ADR headers use one grammar (`Status`, `Supersedes`, `Superseded by`, `Amends`, `Amended by`, each with links). Lint reports a bare `ADR-NNNN` in a header.
- Missing reverse header lines (backlinks and `Superseded by`) are a mechanical edit class. [ADR-0631](../knowledge/documents/links/0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md) writes the `Amended by` and `Superseded in part by` lines through the freshness apply path as insert-only edits with no provider call: a Lervo commit and a notice with the revert command. An undeclared full supersession changes the owner's `Status:` line, so a person settles it.

### 3. Every stop has an owner host and a next action

- A stop ledger in the web records each stop by repository, obligation, and code, with its owner host (the lease holder), the observing host, since, last progress, cause (including the failed verification command), action, and state.
- Only the current lease holder reports a convergence stop as live. A host that finds an obligation from an earlier lease generation marks it transferred or closed and stops repeating it.
- Every failure code maps to one action in an exhaustive table checked at compile time: retry with backoff for transient codes (source bytes changed, snapshot races, ignored-path timeouts), which never surface before a threshold; regenerate once and then hold as Lervo debt (ADR-0561); or park as debt and continue the queue.
- A stop without progress for 24 hours raises one Lervo debt line naming the owner host, the cause, and the exact next command.
- A failed verification suite is judged by its first command that did not pass, the same way in every convergence stage, including the integrator's candidate suite.
  - If that command could not start or exited 126 or 127 (found but not executable, or not found), the host caused the failure. The stage fails with `knowledge_verification_environment_failed`. Such a failure costs moments, so the owner gives it four attempts with backoff, then settles attention that it reevaluates after six hours or after a source or Lervo change.
  - If that command ran out of time, the host may have been busy or the check may hang. Each attempt costs the whole timeout and a busy host outlasts a short backoff, so `knowledge_verification_timed_out` settles at once and is reevaluated the same way.
  - Any other failure, including output over the limit, stays `knowledge_verification_failed` and reruns only after a source or Lervo change.
  - The integrator's orchestrator reports every failed suite as `verification_failed`, the code it also uses when a stored result cannot be read back intact. Its failure is named by command only when the orchestrator accepted every suite's result; any other `verification_failed` keeps its own cause.
  - All three codes keep the suite result as evidence, so the health line names the command.

### 4. One context assembler in the resident host

- The terminal hook becomes a thin client. It sends the prompt and transcript position to the resident host over a private local socket (same user, mode 0600) and prints what it returns. It opens no store and runs no Git. The host records events afterwards. If the host is unreachable, the hook prints the last cached base block and records `host_unreachable`.
- Delivery has three tiers per session epoch. An epoch starts at session start, resume, clear, or compaction.
  - **Base**, once per epoch: workstream headline, health headline, rules that apply everywhere.
  - **Delta**, each turn: only blocks whose content changed in this epoch, plus rules and at most three documents newly relevant to the task paths (paths in the prompt and paths changed since the last turn), resolved through `scoped_to` and `names_path`.
  - **Pull**, on demand: `lervo knowledge query` served from the host's prepared index.
- Lervo installs the Claude Code `SessionStart` hook (including the `compact` source) and detects Codex compaction from the transcript (`compacted` records), so the base returns after every compaction.
- Discord repository work and managed runs call the same assembler, so every channel records `selected`, `injected` (bytes and estimated tokens), and `used` the same way. `used` is a provider read or edit of the path found in the transcript after the turn, not a mention alone.

### 5. The host does no repeated work

- The freshness fence keys on HEAD, the committed Markdown digest, and the hold and candidate state, not on `git status`. A cycle that cannot admit a candidate today and has no deterministic finding does not run.
- Health prefetch runs for repositories this host owns, and only when its inputs changed.
- The resident records CPU and wall time per stage and repository.

### 6. A plan ledger

[ADR-0563](0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md) keeps the plan of a piece of work in a ledger that Lervo extracts from the conversation. The assembler of section 4 delivers its items.

## State, events, privacy, and failure meaning

- The web and the stop ledger are private, rebuildable state. Deleting them loses nothing; the host rebuilds them.
- `context.injected` gains `tier`, `byteCount`, and `estimatedTokens`. A new `context.epoch.started` records `{provider, cause: start|resume|clear|compact, preTokens?, postTokens?}`. Neither carries prompt or document bodies.
- The socket carries prompt text in memory only. The host never writes prompt text to disk.
- A web that fails to build leaves the previous web in place and reports `relation_web_stale` as Lervo debt. Consumers fall back to their previous behaviour for one release.

## Consequences

- One extraction pass replaces five. Find, lint, freshness, and governance agree because they read the same edges.
- Every document has a lifecycle state, and none waits indefinitely.
- The hook no longer pays for storage and Git on every prompt. Context is sent once per epoch, then only as it changes.
- Name edges (packages, commands, ADR numbers) add false suspects. Deterministic resolution absorbs most of them, and precision is reported.
- The order guarantees of ADR-0548 and ADR-0549 ("delivery recorded last") are restated for events the host commits after the hook returns.

## Verification

- **Acceptance:** replaying the ADR-0560 deletion against the documents on `origin/main` marks as suspect at least 28 of the 30 documents that still describe removed parts, with the reason.
- Unevaluated documents fall from 1,516 to under 50 within the cadence period; missing backlinks fall from 107 to 0; no superseded ADR appears in the governing index or default Find.
- Every reported stop has an owner host and a next action; the Mac no longer reports the shiflo, plen, and digimon stops.
- Freshness cycles that admit nothing fall to under one per hour per repository; resident CPU is reported per repository.
- Prompt hook p95 end to end is under 200 ms; unchanged blocks are never resent within an epoch; base context returns after a detected compaction; tokens per turn and the selected, injected, and used counts are reported for terminal and Discord.
