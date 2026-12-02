# Operating attention report contract

`lervo application attention --json` returns an `OperatingAttentionReportV1` with:

- Project and current workstream revision coordinates.
- A stable report digest excluding observation time.
- Explicit workstream, canonicalization-registry, and knowledge-lifecycle coverage.
- Bounded, typed items with action owner, user-authority requirement, blocking state, and next instruction.
- All, omitted, blocking, user-action, and stale item counts.

The projection includes pending workstream decisions and approvals, workstream blockers, nonterminal canonicalization candidates, and current knowledge-lifecycle issues. Workstream approvals and decisions carry a consequence class: `repository_write`, `deployment`, `external_effect`, or, for decisions, `unclassified`. An unclassified decision requires principal-proxy classification; it does not prove a consequential effect. [ADR-0535](../../../decisions/execution/applications/0535-project-core-health-with-actor-owned-attention.md) adds [actor attribution and repository health](repository-health.md), retaining original guidance as `recordedInstruction`. Only structured consequential effects remain user-actionable.

Knowledge-lifecycle items are agent work. Under [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), a reviewed lifecycle plan such as `instruction_canonical_bootstrap_review_required`, `repository_layout_review_required`, or `claude_instruction_bridge_review_required` is applied by Lervo after an independent cross-check, so it has `actionOwner: agent` and `requiresUserAction: false`. The `repository_layout_decision_pending` and `repository_layout_decision_declined` items no longer exist. A new declaration cannot claim `pending_user_approval`, and lifecycle inspection no longer reports `turn_approval_pending`; an item an older version recorded is agent work and does not block.

`canonicalization_review` items belong to the background canonical reviewer (`actionOwner: reviewer`, `requiresUserAction: false`, never blocking), whatever their state. A candidate the reviewer deferred after its one regeneration is held as Lervo debt and says so in its instruction.

Items are deduplicated by stable item ID, ordered with user-authority and blocking items first, and capped at 256 returned records. Classification and totals cover every loaded freshness candidate before this cap;
there is no earlier 16-candidate cutoff. `summary.byKind` retains total and
user-action counts per kind, and `summary.truncatedCount` is exact. Omitted
candidates remain inspectable with `lervo knowledge freshness review <candidate-id>`
and `lervo knowledge freshness status`; the application command retains the
bounded current report.

## Workstream and canonicalization candidates

Under [ADR-0462](../../../decisions/execution/applications/0462-own-workstream-bookkeeping-and-stale-attention.md), a workstream snapshot is stale if:

- Its update time is older than 48 hours.
- Its recorded HEAD is more than 20 commits behind or is not an ancestor of the current HEAD. The distance counts non-merge commits by authors other than Lervo knowledge and release preparation ([ADR-0555](../../../decisions/execution/applications/0555-keep-operating-signals-visible-and-honest.md)). A long-lived process keeps each measured distance by checkout, recorded commit, and HEAD commit, which it reads from Git's files, so a prompt whose HEAD has not moved runs no Git; an unresolvable distance is measured again, because fetching the missing history can resolve it.
- Its update time is in the future.

The optional `workstream` section of `.lervo/knowledge/policy.yaml` configures both thresholds. Every stale-workstream item has `state: "stale"`, `blocking: false`, `requiresUserAction: false`, owner `agent`, and an instruction to re-verify against the repository instead of presenting it as current.

Candidate items expose outcome kind, proposed target paths, and whether proposed content exists, never the summary or proposed Markdown body. Promoted and rejected candidates are terminal and excluded.

## Document drift

Under [ADR-0464](../../../decisions/knowledge/documents/0464-report-document-drift-and-historical-documents.md), document drift warnings from `lervo knowledge lint` appear as knowledge-lifecycle items: at most four warnings plus one overflow item. Each is agent-owned, non-blocking, and requires no user action. Detail contains only relative paths and reason names. Drift warnings remain separate from lifecycle gates and never change terminal lifecycle status.

## Document freshness

[ADR-0463](../../../decisions/knowledge/documents/0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) defines three item kinds. Under [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) none requires user action or blocks, whatever the ownership or class of the bytes:

- `document_freshness_candidate` (`lervo_debt`): a verified candidate Lervo holds until its retried cross-check agrees, attributed to the resident freshness cycle with its `heldReason` and `retryAt`.
- `document_freshness_applied`: an informational, agent-owned apply notice naming the reason, the cross-check verdict, and the revert command; resolves on acknowledgement or after 24 hours.
- `document_freshness_blocked` (`lervo_debt`): the zero-success hold, or a finding held as Lervo debt (`cross_check_disagreement_repeated`, `freshness_evidence_undetermined`, `budget_exceeded`), each with `since` and `retryAt`.

These items carry candidate identifiers, relative paths, classes, and counts, never hunk text. The projection reads rebuildable freshness state in `lervo application attention` and on the cached retrieval prompt path. Unreadable state contributes no item. The compact prompt reads the shared health projection instead of rendering a freshness-review chore.

## Owner-turn capture

[ADR-0467](../../../decisions/knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) defines:

- `durable_instruction_candidate` (`pending_apply`): a stored owner rule the resident has not applied yet, carrying its source (`terminal_prompt`, `conversation`, or `explicit_intake`), normalized title, target path, and status command.
- `captured_decision` (`lervo_debt`): a held owner decision Lervo could not ground as a canonical rule (`heldKind: decision`) or a captured rule the independent cross-check rejected after one regeneration (`heldKind: cross_check_disagreement`), with a dismiss command. Other decisions enter canon through the same cross-checked rule path as owner rules.

Under [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), instruction candidates and held items belong to the knowledge resident as Lervo debt, with `requiresUserAction: false`. They are non-blocking and carry normalized titles, never owner or agent turn text.

`instruction_capture_blocked` (`lervo_debt`) appears once per host while owner turns are queued but the host lacks delegation to assess them. It carries the queued count and since when, and never requires owner action.

## Held foreground effects

Under [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), `held_effect` (`lervo_debt`) appears for each foreground effect Lervo held instead of applying, at most 32: an `upgrade_knowledge` plan whose cross-check disagreed (`cross_check_disagreement_repeated`) or found no admitted provider (`cross_check_unavailable`), an `upgrade_terminal_integration` change whose verification failed and was restored (`verification_failed`), or a `capability_install` whose two-session check disagreed (`stronger_check_disagreement`). It carries the effect, a plan ID or capability coordinate, the reason, attempts, and `since`, never a path or content. It is non-blocking, `requiresUserAction: false`, and resolves when the next upgrade or install applies or the plan changes. The projection reads `.lervo/data/held-effects.json`; an unreadable file contributes no item.

`git_index_lock_stale` (`action_required`) appears once per checkout when Lervo can prove its Git index lock abandoned. The lock must be empty, at least ten minutes old by a modification time not in the future, and on local storage. No Git process may be visible on this host: `ps` must list none and must not be limited by `hidepid`. Under WSL, `/mnt/c/Windows/System32/tasklist.exe` must also list no `git.exe` within three seconds. Storage is local when its mount is not NFS, SMB or CIFS, 9p (such as WSL's `/mnt/c`), FUSE, or another shared type on Linux, and when it carries the `local` flag on macOS. Every check that cannot answer leaves the lock unproven. Git leaves such a lock when a command is killed. Every later Lervo commit then fails, and the lock never clears by itself. The item carries the lock `path`, relative to the repository root when inside it, its `ageSeconds`, and `since`, the lock's modification time. It is non-blocking, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_repository_file`. The lock belongs to the owner's repository, so Lervo never deletes it. A Git process Lervo cannot see may still hold it, such as one in a container, in another virtual machine, or on another host sharing the storage. The instruction therefore tells the owner to first close any IDE, container, or other host that may be using the repository. It then names the shell-quoted `rm` of the exact file. An unproven lock produces no item, and the commit paths keep reporting `git_unavailable_or_busy`. A proven one makes the knowledge effect preflight hold with detail `git_index_lock_stale` instead. `lervo upgrade` then adds a `git_index_lock_stale` blocker with the path and the owner's step to the knowledge and terminal integration stages it holds. The blocker names the modification time rather than the age, because the upgrade plan ID hashes it and must not change every minute.

`room_routing_unreadable` (`action_required`) appears once per file, at most five on a host, while a room routing state file that the resident core could not read stands set aside ([Lervo ADE rooms](../product-surfaces/ade-rooms.md), "When the routing state fails"). The core went on without that state, so what a conversation's agents owed each other before then may not return. The item carries the absolute host-local `path` of the file set aside, `since` (when it was set aside), and `ageSeconds`. It is non-blocking, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_host_file`. Its instruction says to mention an agent again where an answer is missing and to remove the file once the owner has looked. Lervo never removes the file. The projection reads only the file's status, never its content. A file that cannot be observed produces no item.

`commitment_gate_unchecked` (`action_required`) appears once, while an `agent.commitment.gate_unchecked` event with `reason: launch_records_unreadable` and no agent is under 24 hours old ([agent commitments and the Stop gate](../../knowledge/knowledge-store/agent-commitments.md#when-the-gate-cannot-check)). Such a `Stop` could not read the hosted launch records, so it could not tell whose commitments to check, and no room line reaches a lead. The item carries `reason`, `since` (the newest such `Stop`), `ageSeconds`, and `count` (how many such `Stop`s the last 24 hours hold). It is non-blocking, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_host_file`. Its instruction says to make the hosted launch records readable; Lervo never rewrites them. The projection reads the newest 500 such events from the repository's event store.

`commitment_wake_missed` (`action_required`) appears once per reason while the core-link resident could not wake the holder of a commitment captured after its turn ([commitment waits](../../knowledge/knowledge-store/commitment-waits.md#a-commitment-captured-after-its-turn)). Its `reason` is one of:

- `record_unwritable`: the event store could not take a wake's record, so the wake was not delivered;
- `records_unreadable`: the wake records could not be read completely;
- `store_unreadable`: the store could not be read;
- `delivery_failed`: a recorded wake's delivery failed 8 times in a row and is still tried every 15 minutes.

The item carries `reason`, `commitmentIds` (the commitments whose holders wait; empty when nothing could be read), `since` (the first look that found the reason, in this run of misses), and `lastAt`. It is non-blocking, `actionOwner: user`, and `requiresUserAction: true`. For the first three reasons its consequence is `owner_host_file`, and its instruction says to make the event store and Lervo state readable and writable. For `delivery_failed` it has no consequence, and its instruction says to open a conversation with each named commitment's agent so its session can take the wake. Each holder still meets its commitments at its next turn's end. The first look of the repository without the reason removes it. The projection reads only the private record `.lervo/state/knowledge/agent-memory/gate/wake-misses.json`, which holds item IDs, reasons, and times, never commitment text.

`agent_memory_unattributed` appears once per checkout when hooks could not tell which agent a session runs as because the hosted launch records were corrupt, oversized, or could not be read ([agent memory entries](../../knowledge/knowledge-store/agent-memory-entries.md#capture-from-a-turn)). Such a `Stop` captures nothing, and such a session start, action, or prompt delivers no memory, rather than guess; no agent's health line can carry it. The item carries `reason: launch_records_unreadable`, `firstAt`, `since` (the newest such hook), `ageSeconds`, `recoveredAt`, `captures` (turns not captured), and `deliveries` (hook answers that carried no memory). While the records still do not read it is `action_required`, non-blocking, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_host_file`, and its instruction says to make the records readable. Once a hook reads them again, `recoveredAt` is set and the item is `informational` with no owner action, naming what was lost, since the missed memory is not recovered. The item clears 24 hours after `since`, the last hook that could not read the records, recovered or not: the same window as `commitment_gate_unchecked`, so the two separate items appear and clear together. The projection reads only the private record `.lervo/state/knowledge/agent-memory/unattributed.json`.

`workspace_worktree_foreign` (`action_required`) appears once per hosted workspace of the project, at most 16, while something stands at the path Lervo made for its worktree and the repository does not list that path as a worktree ([Lervo ADE rooms](../product-surfaces/ade-rooms.md), "A session's worktree"). Turns and mentions that need the worktree fail with the same code meanwhile, and Lervo prepares no workspace in its place. The item carries the absolute host-local `path` and the `workspaceId`. It is non-blocking, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_host_file`, and it carries no time: nothing records when the worktree's entry was lost. Its instruction says to save what the directory holds and then to restore it as a worktree or move it away. The projection reads the host's launch records and one worktree listing of the repository. Records or a repository it cannot read produce no item, and a retired workspace produces none.

`cli_resident_stale` (`action_required`) appears once per live resident CLI process that loaded another CLI version than the installed one ([ADR-0685](../../../decisions/distribution/0685-name-residents-that-run-an-older-cli.md)). The resident is `application_serve`, `knowledge_worker`, `knowledge_host_worker`, or `host_follow`. The item carries `processId`, `runningVersion`, `installedVersion`, `since` (when the resident started), and `ageSeconds`. It is non-blocking, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_process`. Its instruction names how to restart that resident when the owner chooses and says that Lervo never stops it. Proof is the resident's own record with a matching process birth identity. A resident without a readable record, a process that cannot be observed, or an unreadable installed version produces no item. That case is unknown, not current, and `lervo upgrade` reports it in `cliResidents.unknownCount`.

On a Hub-coordinated host that does not own convergence, the candidate instruction names the owner host where the candidate is applied. The compact prompt includes capture upkeep in the cached health section; full applied owner rules remain in the instruction preamble.

## Conversation sweep

The host's conversation sweep ([ADR-0695](../../../decisions/coordination/conversations/agent-organization/0695-close-finished-conversations-from-the-core.md)) reports after the fact through three kinds. Each comes from the host-local `conversation-cleanup.json` beside `hosted-launches.json`, which holds titles, absolute host-local paths, branches, and sizes, never message text. No event carries it. A report that does not exist yet produces no item.

`conversations_cleaned` (`informational`) appears once per project while the sweep has removed conversations of that project since the owner last acknowledged them. It carries `count`, `bytesFreed` (each worktree measured just before removal), at most ten `titles` (newest first), `since` (the oldest unacknowledged removal), and `lastRemovedAt`. It is non-blocking and never requires the owner: each removal is already reversible, because the report keeps every removed conversation for 30 days with the `git worktree add` command that brings its worktree back. When the project store lacked the worktree's workstream snapshot, the sweep copied that file into `conversation-cleanup-workstreams/` beside the report, and the command puts the copy back; the copy leaves with its entry. The owner has seen it when they run `lervo workspace sweep acknowledge` or expand or dismiss the ADE's footer line. Acknowledging also clears `sweep_interrupted`. The footer line is a transient line under the footer rule; this item is what stays until the owner has seen it.

`conversations_unrecoverable` (`informational`) appears once per finished conversation of the project that the sweep kept, at most 16. It carries `workspaceId`, the absolute host-local `path`, `title`, `reason`, `bytes`, and `since` (when a sweep first kept it for that reason). The reason is `uncommitted_changes`, `unpushed_commits`, `reflog_only_commits`, `operation_in_progress`, `worktree_refs`, `ignored_files`, or `answer_owed`. It is non-blocking and does not require the owner. Lervo never removes that worktree; its instruction says what it holds and that the owner may remove it.

`conversation_cleanup_degraded` appears once per cause while the cause holds, on every project's report of the host, never once per sweep. `gh_missing` (`credentials_missing`, consequence `credentials`) and `gh_failed` (`lervo_debt`) mean conversations are judged by the default branch alone (`main_only`), which removes less, never more. Each run records `judgedBy` in the report. `sweep_failed` and `sweep_interrupted` (`lervo_debt`) tell a sweep that threw from one that started and never finished. `older_rules` (`lervo_debt`) means a resident of an older Lervo found the report written by newer rules and swept nothing. `report_unreadable` (`action_required`, consequence `owner_host_file`) means no sweep runs, because the rules version is unknown; Lervo never writes over the file. Its instruction says to move the file aside rather than delete it, because it holds the restore commands of the last 30 days and the rules version that keeps an older Lervo from sweeping. The item carries `cause`, a closed `detail` code or null, `since`, and `lastSeenAt`.

## Cross-host knowledge convergence

[ADR-0466](../../../decisions/coordination/sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md) defines two item kinds; ADR-0468 adds a second publication item:

- `knowledge_convergence_owner` appears when this host's ownership verdict is `unverifiable` or `contended`. It carries the role, reason, Hub failure code and HTTP status when recorded, holder label, and observation time. Its instruction names the remediation for that failure code.
- `knowledge_publication` appears when the last publication of the owner's knowledge commits failed or was superseded by a conflict with the current base. It carries the failure code, path-free detail, pull request URL, occurrence count, and first observation. For a `gh` failure, detail is `gh <step> exit <code> <class>`, and the instruction names the remediation for the `auth`, `network`, `not_installed`, `not_mergeable`, or `not_found` class.
- A second `knowledge_publication` item, with failure code `knowledge_supersession_held`, appears when this checkout keeps superseded knowledge commits it could not drop ([ADR-0468](../../../decisions/coordination/sync/0468-propagate-knowledge-supersession-across-replicated-checkouts.md)). Detail gives the commit count and reason; the instruction names the remediation for that reason.

Ownership and publication recovery belong to the resident and knowledge publisher. A `knowledge_publication` item requires user action only for a `gh` failure of class `auth`, because Lervo cannot create credentials; Lervo retries every other publication failure itself.
Structured `hub_forbidden` requires owner scope authority; `hub_unauthorized`
and `token_file_unreadable` require credential authority. Knowledge delegation
cannot grant those effects. Other failures do not establish owner authority. They are non-blocking; their source instructions remain inspectable. Each yields at most one item. The projection reads only the private fence, publication state, and supersession ledger; an unreadable file contributes no item.

[ADR-0469](../../../decisions/coordination/sync/0469-keep-background-knowledge-continuous-on-every-host.md) adds `knowledge_convergence_continuity`: one item per [continuity finding](../../../specs/background-knowledge-convergence/runtime/ownership-and-activation/continuity.md#findings) of severity `attention` or `lervo_debt`, at most 16. Each carries the finding code, severity, a closed detail code or host label, and the last reconciliation time. Its instruction names the exact remediation. Under ADR-0561 no item requires user action: a `lervo_debt` item has state `lervo_debt` and belongs to the host resident, which renews within the installed policy limits. All are non-blocking. The projection reads the delegation, host policy, fence, publication state, and continuity state without contacting the Hub. With the coordination gate open, the same kind also carries `convergence_stage_held`: a knowledge convergence stage a conversation has held for more than a day, with the holder's conversation workspace ID as its detail and the stage's wait start as its time ([Lervo ADE coordination](../product-surfaces/ade-coordination.md#conflicts)), at most 8.

## Coverage

`unavailable` coverage is not an empty success: aggregate status remains `action_required`, even when no item could be read. The background health path reports missing or unverifiable workstream state as
`unavailable`, without recovery, and records freshness/capture/convergence source
coverage separately. A missing workstream on the existing full inspection path
is reported as missing without inventing a blocker; a repository may legitimately have no current continuation.

## Privacy and failure meaning

The report may contain bounded workstream questions and approval summaries, repository-relative source paths, responsibility classes, candidate hashes, issue codes, and prescribed local commands. It excludes prompt bodies, provider output, credentials, native provider session IDs, absolute paths, and hidden reasoning.

Invalid or unsafe canonicalization state makes canonicalization coverage unavailable. Failed lifecycle inspection makes lifecycle coverage unavailable. Direct prompt retrieval remains available with degraded coverage visible. The explicit application command has the same read-only meaning and grants no resolution authority.
