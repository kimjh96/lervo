# Context server sample, 2026-12-08

Status: `recorded`
As of: 2026-12-08

This counts, for two hours of ordinary work on the owner's Mac, how often the context server could not take a prompt and how often a terminal hook ran out of time, and names the code behind each. Lervo 0.95.1 was installed by the host follower at 2026-12-08T05:25:15Z, and the window is 05:25:16Z to 07:25:16Z. Eight agents worked in the `lervo` project. No load was generated, and no Lervo process was signalled, restarted, or attached to.

## Method

- Events: a read-only backup copy of the `lervo` event store, taken at about 07:25Z. Counted types: `execution.stages.observed`, `terminal.context.base_delivered`, and `terminal.turn.cached_base_observed`.
- Server exits: the `contextServerExit` lines of `~/Library/Logs/Lervo/host-follow.log` in the window ([resident context socket](../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)).
- Failure reasons: the provider session transcripts of the `lervo` checkouts on this Mac, read only for the `Lervo context degraded (<reason>)` and `Lervo cached base context` notices that a prompt hook prints. Lines are deduplicated by timestamp across files. Nothing else from the transcripts was kept.
- A process sampler read `ps` every second from 06:24Z to 07:25Z for context server starts and exits, and logged any pass of its own loop that slept over 1.5 s as a host stall.

## Limits

- **Failure reasons are missing from the event store.** `failureReason` is in the `execution.stages.observed` schema but was missing from that event's redaction allowlist, so every failed hook's reason was dropped before it was stored. All 25 failed observations in the window have none. `37955c8ba` fixes this on `main` and adds a test that checks every allowlist against its schema, but no release carries it yet.
- **Stop hooks print no reason.** A `Stop` that does not block answers `{}` (`apps/cli/src/terminal-stop-answer.ts:1-4`), so its reason exists only in the dropped field. The window has no source for the reasons of the 12 failed `Stop` hooks.
- **Cold or warm is not recorded.** A terminal hook builds its stage observation without a declared profile, so every stage records `coldState: "unknown"` (`apps/cli/src/terminal-stage-observation.ts:76`). Whether a slow snapshot ran on an empty cache cannot be read.
- Transcripts show 27 cached-base answers in `lervo` sessions, and the event store records 23 deliveries. A delivery is recorded on the next served prompt in the same checkout, so answers near the end of the window or in a checkout that saw no later served prompt are not yet recorded.

## Prompts the context server could not take

By the event store, 90 prompts reached a hook in the window: the server served 67, and 23 recorded deliveries came from the cached base. By the transcripts, which do not wait for a later served prompt, the launcher answered 27 from the cached base, 27 of 94. Either way, about one prompt in four got no documents. Each cached-base answer told the agent that no documents, repository state, or knowledge health were inspected.

| Reason recorded on the delivery | Count | Meaning                                    |
| ------------------------------- | ----- | ------------------------------------------ |
| `unreachable`                   | 12    | The socket did not answer in time.         |
| `declined_busy`                 | 9     | Every lane was busy and declined.          |
| `no_server`                     | 2     | No socket existed when the launcher asked. |

By 10-minute slot: 05:30 1, 05:40 1, 05:50 2, 06:00 4, 06:20 8, 06:30 5, 06:50 2. Thirteen of the 23 fell from 06:20Z to 06:40Z.

**Cause in code.** Context server processes kept exiting at the run limit, and prompts that arrived while a process drained or restarted found it busy, unreachable, or gone. The window has 21 `contextServerExit` lines, all `run_limit`. 17 of them came from 06:16Z to 06:30Z, and 4 came from 05:41Z to 05:44Z. A process exits at the run limit, which is the 15 s hook budget plus 5 s (`TERMINAL_CONTEXT_RUN_LIMIT_MS` in `apps/cli/src/terminal-hook-budget.ts`), when work a deadline gave up on is still running. `withinTerminalDeadline` stops waiting at its deadline but does not stop the operation, and the process takes no other request until that work settles. The work still running at each exit was:

| Work still running     | Exits | Where it is given up on                                                              |
| ---------------------- | ----- | ------------------------------------------------------------------------------------ |
| `knowledge_delivery`   | 9     | Tool hook, `apps/cli/src/terminal-knowledge-hooks.ts:193`                            |
| `work_change`          | 7     | Tool hook, `apps/cli/src/terminal-knowledge-hooks.ts:285`, always with the one above |
| `turn_freshness`       | 6     | `Stop`, `freshnessBlockAtStop` in `apps/cli/src/terminal-freshness-turn-end.ts`      |
| `lifecycle_inspection` | 3     | `Stop`, with `turn_judgment`                                                         |
| `hook`                 | 2     | The hook itself was still running                                                    |
| prompt reads           | 1     | `base_context`, `prompt_knowledge`, `prompt_memory`                                  |

The sampler, which started at 06:24Z, saw 13 server starts, 13 exits, and no stall over 1.5 s, so the host was not frozen. Hook volume did not rise either: 06:20Z had 8 stage observations against 18 at 05:50Z. The host follower's repository pass over seven repositories ran from about 06:23Z to 06:32Z (`repositories_retried` at 06:32:42Z) and overlaps the cluster, but no line ties it to any exit.

## Hooks that ran out of time

| Hook               | Observations | Failed | Failed stage                                  |
| ------------------ | ------------ | ------ | --------------------------------------------- |
| `UserPromptSubmit` | 67           | 13     | `repository_snapshot` 9, `context_assembly` 4 |
| `Stop`             | 56           | 12     | `lifecycle_inspection` 12                     |

The 13 failed prompts printed their reasons in the transcripts. They match the stages above exactly:

| Reason                                  | Count |
| --------------------------------------- | ----- |
| `repository_snapshot_deadline_exceeded` | 8     |
| `hook_deadline_exceeded`                | 4     |
| `repository_snapshot_failed`            | 1     |

**`hook_deadline_exceeded`: 4 prompts, known, and 0 to 6 `Stop` hooks, unknown.** The 4 prompts reached the shared stage deadline, two-thirds of the 15 s budget, in `context_assembly`. In two, the knowledge `query_projection` alone took 10.3 s and 11.6 s. In the other two, a 6.3 s snapshot left too little for the projection. For `Stop`, 6 of the 12 failures ended with a total under 10 s. The deadline counts from inside the hook, so those 6 did not reach it and failed for another reason, most likely `lifecycle_inspection_failed`. The other 6 ran 10.0 to 13.3 s and may be deadline failures. Their reasons cannot be read until `37955c8ba` ships.

**`repository_snapshot_deadline_exceeded`: 8.** The snapshot deadline is half the hook budget, 7.5 s. Completed snapshots took a median 0.7 s (p90 3.2 s, maximum 6.3 s), and failed ones a median 6.2 s (maximum 9.4 s). Eight of the nine snapshot failures came from 06:09Z to 06:31Z, while server processes kept exiting. A server restart does not empty the snapshot cache. The terminal snapshot keeps its file hashes per checkout in `.lervo/state/cache/terminal-repository-snapshot.json` (`apps/cli/src/terminal-repository-snapshot.ts:53`), and `capturePersistentRepositorySnapshot` reads that file when the process holds no copy (`packages/orchestrator/src/repository-snapshot-file-cache.ts:69-77`). The in-memory copy (`:101`) only saves that read. A fresh server therefore pays one read and parse of a file of about 2.4 MB, and rehashes only files whose stat identity changed. The cache is cold only when that file is missing or invalid. The window does not show why the failed snapshots were slow, and with `coldState` always `unknown` it cannot show whether any of them started from a missing file.

**`Stop` lifecycle inspection.** Completed inspections on the server took a median 0.9 s (p90 2.8 s), and failed ones a median 6.2 s (maximum 9.9 s).

## Follow-ups

| Item                                                                        | Owner | Record                              |
| --------------------------------------------------------------------------- | ----- | ----------------------------------- |
| Stop `turn_freshness` from outliving its deadline and forcing an exit       | Haru  | `pli_0112a7d7`                      |
| Stop `knowledge_delivery` from outliving its deadline and forcing an exit   | Juno  | `pli_c65a9dd1`                      |
| Ship `37955c8ba`, then read the `Stop` failure reasons from the event store | Sena  | `pli_1e89fe46`, then `pli_eda72547` |
| Record whether each terminal snapshot ran on a cold or warm cache           | Noel  | `pli_7f3290ea`                      |

Repeat this sample after the first two items are installed (`pli_ea25e787`). Success is no `run_limit` exit from those two work names and fewer than one cached-base answer in twenty prompts, counted from the transcript notices, which do not lag behind the window's end.
