# Cycle cost observation

Each completed host-resident cycle reports what it spent, so fence and capture work can be measured before it is redesigned. The report counts work; it proves no currency, freshness, ownership or authority.

## Output

`lervo knowledge worker --watch --host` prints one line per completed cycle: `{ at, pid, cliVersion, repositoryRoot, result, cost, memory, conditions }`. Skipped cycles print nothing, as before. `at`, `pid` and `cliVersion` name the time the line is written, the resident process, and the CLI version that process started with, because one host log outlives each resident: an upgrade starts a new process that appends to the same file. A version the process could not read is `null`, not omitted. Each failure line starts with the same three values as text, `<at> pid <pid> lervo <cliVersion|unknown> `, before the failure it names. A refused start writes its first line with the same prefix: the managed service restarts it every few seconds into the same log, so `knowledge_host_config_invalid` and a refused argument name their time, process and version too. The per-repository `lervo knowledge worker --watch` stamps its cycle lines `{ at, pid, cliVersion, result }`, its failure lines, and the line of a worker that fails to start the same way. `memory` is `{ heapUsedBytes, rssBytes }`: the whole process's V8 heap in use and resident set size when the line is written, read inside the process. A swapped-out page lowers the resident set size but not the heap figure, so heap growth stays visible when the host swaps. The heap figure still holds garbage not yet collected, so the lowest values over many cycles approximate the retained heap. It covers the resident process only, not provider CLIs or Git child processes. A memory read that throws leaves `memory` null, so the line is still written and the cycle is unaffected. `conditions` is `{ loadAverage, cycles: { running, waiting } }`, the values each [failure line](../../cli-wrappers/watch-and-cleanup.md) ends with, so a failure can be compared with cycles that finished; a value that could not be read is `null`. The per-repository worker's cycle lines do not carry it. `cost` is:

- `gitProcesses`: Git processes the cycle started.
- `wallMilliseconds` and `cpuMicroseconds`: elapsed time and process CPU (`process.cpuUsage()`, user plus system) for the cycle.
- `loopActiveMilliseconds`: how long the process's main thread was busy in that time (`performance.eventLoopUtilization()`), for the cycle and for each scope. It tells what a long cycle waited for ([ADR-1038](../../../../../decisions/knowledge/maintenance/cycle-observation/1038-read-the-repository-once-in-one-convergence-discovery-and-name-what-it-waits-for.md)). Far more busy time than CPU time means that the thread had work and did not run: it waited for a processor, or stood in a blocking call. Little busy time in a long wall time means that it waited for something else, such as Git, a file, or a provider. A line without the field is from a build before it, and the reading is unknown.
- `scopes`: per scope, `{ calls, wallMilliseconds, cpuMicroseconds, loopActiveMilliseconds, gitProcesses }`, where `gitProcesses` maps each Git subcommand, such as `rev-parse` or `ls-files`, to a count.

The cost covers the fence observation and the full cycle. Publication and health projection refreshes run afterwards and are not included.

`result` is what the cycle returned. Document freshness has two steps in it, and each reports for itself:

- `freshness` is the step after convergence, which takes a full turn. `yielded` means convergence still had work, so the step waits; with a standing backlog that is every cycle.
- `freshnessPreparation` is the step before the other stages, which runs on every third turn of the schedule, checks the repository, and applies one verified edit only in the knowledge store view while no convergence stage is in flight ([ADR-0909](../../../../../decisions/knowledge/documents/freshness/0909-apply-freshness-edits-in-the-store-view-beside-queued-convergence.md)). Once preparation has finished, every result the cycle returns carries what it found, also when an upgrade abandons a later stage midway. `completed` or `unchanged` here means the check ran, whatever `freshness` says. When the turn also ran the review of its own proposal, the counts cover both cycles, and `reviewDue` says whether a proposal still waits for a review that the day's budget can pay ([ADR-1025](../../../../../decisions/knowledge/documents/freshness/1025-settle-a-stale-document-finding-in-one-reserved-turn.md)).

A turn that only prepared did not look at convergence. Its result carries the last observation, and `convergenceObservedAt` says when that was made; the recorded observation keeps its own time ([ADR-1053](../../../../../decisions/knowledge/maintenance/admission/1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md)).

An absent `freshnessPreparation` does not say that the cycle had no preparation to do. Either it was not this cycle's turn, or the cycle ended before preparation finished, for example because an upgrade abandoned its scan. When a later stage fails, the cycle returns no `result`: the log holds that failure only, and a preparation that recorded an outcome is found in its `document.freshness.cycle.completed` event.

`ownerTurns.deferredCalls` counts the governed provider calls that the owner-turn steps asked for and had put off, by call stage and then by reason, such as `{ "owner_rule_scope": { "knowledge_foreground_yield": 1 } }`. The reasons are fixed codes:

- `knowledge_turn_quantum_spent`: an earlier step already spent the cycle's owner-turn call.
- `knowledge_capacity_unavailable`: the host had no free call slot.
- `knowledge_foreground_yield`: a foreground turn was running and the share was not open to this call.
- `knowledge_provider_paused`: the provider is paused on this host.
- `provider_not_admitted`: the repository's background work has no admitted provider.
- `knowledge_authority_unavailable`: the call's ceiling or admission could not be read.

`{}` means no call was put off. A stage that is absent asked for no call that was put off; it does not say that the stage had nothing due, because a step can stop before it asks. The counts carry no rule, turn or repository text. A line written by a build without this field has no `deferredCalls`, and its reasons are unknown.

### The check of agents' memory

The check runs beside the cycles ([ADR-0973](../../../../../decisions/knowledge/store/agent-memory/0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md)), so it has a line of its own: `{ at, pid, cliVersion, repositoryRoot, memoryCheck, conditions }`, one per pass of at most five minutes that asked, settled, or failed something, or was put off. `memoryCheck` holds `calls` (provider calls that ran), `oneRuleCalls` (those of `calls` that asked about one rule for several entries) and `oneRuleEntries` (the entries they carried; a line without the two is from a build before them, and the counts are unknown), `unanswered` (those of `calls` that gave no verdict on any entry they carried; a line without it is from a build before it, and the count is unknown), `noGap`, `checked` (entries settled against every rule), `held`, `released`, `failed`, `due` (entries still due when the pass ended), `ended`, and `deferral`. `ended` is `none_due`, `time_spent`, `deferred`, or `stopped`; `deferral` is one of the reasons above when `ended` is `deferred`, else `null`. A call that waits for a gap is not a deferral: `noGap` counts the times a call was refused because another background call ran, so a pass with `calls` 0 and `ended` `time_spent` found no gap in its whole time. The line carries no path of an entry, no rule, and no text.

`packages/repository-knowledge-runtime/src/instruction-capture-assessment.ts` reports each put-off call where every governed owner-turn call passes, and `packages/repository-knowledge-runtime/src/owner-turn-capture-work.ts` counts them for the cycle. The tests are `packages/repository-knowledge-runtime/test/governed-placement-call.test.ts`, `packages/repository-knowledge-runtime/test/owner-turn-capture-work.test.ts`, and, for a cited rule's judgment that meets a spent call, `packages/repository-knowledge-runtime/test/instruction-capture-cited-review.test.ts`.

## Scopes

Scope names are fixed labels in code, joined by `/` and nested at most five deep:

- `fingerprint`: the change fence.
- `admission_wait`: the time a cycle waits for the host's [one full-cycle admission](admission.md), while other repositories' cycles or an upgrade hold it. `admission_release` is the time it takes to give the admission back. `packages/repository-knowledge-runtime/src/resident-full-cycle.ts` opens both, and `packages/repository-knowledge-runtime/test/loop.test.ts` tests them. A line written before these scopes existed holds the wait only in `wallMilliseconds`.
- Worker phases: `terminal_skills`, `artifact_retention`, `freshness_prepare`, `retention`, `owner_turns`, `decision_comparison`, `practice`, `change_review`, `convergence`, `back_links` and `freshness`. `decision_comparison` holds both comparison lanes of a cycle ([ADR-0930](../../../../../decisions/knowledge/documents/links/0930-compare-each-new-decision-record-with-the-older-ones.md)).
- Within `owner_turns`: `owner_rules`, the apply of stored owner rules. It runs between capture and scope derivation, so a captured rule is due for derivation in the cycle that stores it ([ADR-0732](../../../../../decisions/knowledge/store/0732-place-an-owner-rules-scope-where-the-rule-is-written.md)), and its time counts in `owner_turns` too. Each step has its own scope: `instruction_capture`, `agent_turn_cleanup`, `private_write_cleanup`, `rule_review`, `rule_scope`, `rule_enforcement`, `turn_judgment`, `rule_report`, `rule_repeats` and `agent_memory`. `rule_report` holds no request to GitHub: the CI runs it counts are read outside the cycle ([ADR-0962](../../../../../decisions/knowledge/maintenance/admission/0962-read-the-days-ci-runs-outside-the-full-cycle.md)). Before they had one, 1,199 of the 1,857 owner-turn CPU seconds in an 11.5 h host log named no step ([Mac host resource use](../../../../../evidence/operations/mac-host-resource-use-2026-12-08.md)).
- Within `convergence`: `discover`, `dependency`, and `<stage>.<phase>` for each host call, where the phase is `prepare`, `assert_current`, `run`, `settle` or `settle_authority`. `settle` is the exact capture before the write transaction, and `settle_authority` the authority check inside it. Calls made before the owner claims a stage use `discovery` as the stage.
- Within `convergence/discover`: `fence` (the change fence before and after), `scan`, `capture`, `normalization`, `currency`, `candidates`, `history`, `dispositions` and `publication_pages`. Within `currency`: `bootstrap`, `layout`, `migration`, `bridge`, `lint`, `lifecycle`, and the one closing `scan`, or `scan_reuse_check` when that scan is reused. Time in `discover` that none of them holds has no name.
- Nested work: `provider_poll` (the once-per-second check during a provider call), `capture` (one complete source capture), `scan` and `tool_ownership`.
- Within `terminal_skills`: `catalog` (reading the installed skill catalog), `transcript` (one turn's verified transcript range), `practice_observation` and `usage_refresh` (the skill usage projection).
- Within `artifact_retention`: `roots` (the retention roots from the event log), `files` (listing the store's objects), `classify`, `references` (reading objects for references) and `sweep`.

While a cycle runs, the first two levels of the scope it is in are also the step shown for the [holder of the full-cycle admission](admission.md) ([ADR-0960](../../../../../decisions/knowledge/maintenance/admission/0960-show-who-holds-the-knowledge-cycle-slot.md)).

Git processes count only in the innermost scope. Wall, CPU and busy time are inclusive: a scope's time also contains its nested scopes.

The outermost scopes of a cycle run one after another, so a repository's cycle time parts into three: `admission_wait` is waiting for other work on the host, the other outermost scopes are this cycle's own work, and `wallMilliseconds` minus all outermost scopes is time no scope names. Read the last part as unknown, never as waiting. Provider calls count as this cycle's work.

## Attribution and bounds

Git processes are attributed through the async context that started them, so work for another repository in the same host process is never counted. Asynchronous spawns are observed through Node's `child_process` diagnostics channel. Synchronous spawns publish nothing there, so each synchronous Git call site records itself. CPU and busy time are the whole process's, so concurrent residents share them.

A report holds at most 256 scopes and 48 subcommands per scope; further ones count under `other`. A label that is not a lowercase identifier also counts as `other`. A subcommand is named only when it is one of the Git commands Lervo runs; an alias, or a value read where a command was expected, counts as `other`. Report objects have no prototype, so no name can shadow an inherited property.

## Privacy and failure meaning

The report carries counts, fixed scope labels, timings, the two memory sizes, the load average and the two cycle counts only: no path, argument, output or body. Observation never fails a cycle and never changes its result. When nothing observes process cost, scopes are plain calls. The report is not persisted and records no canonical event.
