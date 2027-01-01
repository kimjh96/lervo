# ADR-0923: Show the last recorded knowledge lifecycle and record it in the background

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0776](0776-read-attentions-knowledge-lifecycle-as-recorded-for-its-revision.md) (what attention does when no entry matches its revision)
Amended by: [ADR-1110](../../knowledge/maintenance/cycle-observation/1110-refresh-repository-health-in-a-process-of-its-own.md) (the slot is in the process that refreshes health), [ADR-1107](../../knowledge/maintenance/preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (a recording takes unchanged files from kept readings, so it costs less than stated here), [ADR-1139](../../knowledge/maintenance/preparation/1139-rebuild-a-checkouts-generated-knowledge-where-its-health-is-refreshed.md) (a checkout's bundle is rebuilt first in the slot), [ADR-1165](1165-name-the-moment-a-recorded-knowledge-lifecycle-describes.md) (an entry is current only for the same HEAD and the same files outside the revision too)
Amended by: [ADR-1177](../../knowledge/maintenance/preparation/following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (a gate takes the resident's entry too), [ADR-1180](../../knowledge/maintenance/preparation/following/1180-name-all-generated-knowledge-in-a-recorded-lifecycles-moment.md) (which entries count as current, and a knowledge write during a recording discards it), [ADR-1191](../../knowledge/maintenance/preparation/following/1191-keep-an-inspections-answer-while-only-code-changes.md) (an entry stays current while only code changes)
Related: [ADR-0356](0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md), [ADR-0601](../../knowledge/maintenance/0601-read-queues-health-inputs-and-retention-roots-once-per-change.md), `pli_c7097b9f`, `pli_1f913751`, `pli_acaa8509`

## Context

ADR-0776 made attention read the lifecycle entry recorded for its exact revision, and inspect completely when there is none. On 2026-12-24, `lervo application attention --json` still took 32.5 s and 18.1 s in `~/Lervo/lervo` (CLI 0.105.11), and 88.2 s in a profiled run with no matching entry.

The cause is who writes the entry. Only a complete inspection writes it, and outside the gates only attention ran one, in the foreground. The resident reads the entry when it refreshes the health projection but never writes one. Every commit and every file change moves the revision. In three days, HEAD moved 81 times in this repository, 136 times in `axli`, and 64 times in `flemo`. So in a busy repository the reader usually paid for the complete inspection: the event log walk, the scan, and the lint.

A linked worktree has its own revision and its own entry, and no resident, so an agent's read there almost never matched.

## Decision

1. Attention shows the last lifecycle a complete inspection recorded, whatever revision it describes.
   - An entry for the present revision, knowledge projection, and CLI version is reported as `cached`, as before.
   - Any other entry is reported as `earlier`, and a limitation line gives the time it was recorded.
2. A linked worktree uses its own entry when that entry is current. Otherwise it takes the repository's entry if that one is current or newer, and its own if not.
3. Attention inspects completely in the foreground only when nothing was ever recorded. It reports `complete`.
4. The resident records the lifecycle again after a refresh when the recorded one is `earlier` and at least one hour old. It runs in the same one-at-a-time slot as the knowledge snapshot scan, reuses the revision the health refresh captured (ADR-0601), and no refresh, cycle, or `stop()` waits for it. It reads no execution events, as the resident's own currency inspection does not.

`earlier` never counts as current. The report status is not `current`, and the health measure for Lervo debt counts its coverage as incomplete.

What does not change: `Stop`, the turn settlement worker, declarations, and `lervo terminal` inspection keep the exact match of ADR-0356. The cache file, its coordinates, and its contents are unchanged. The recorded time is the file's modification time.

### Why one hour

One recording costs about 17 s of CPU in this repository. A repository that changes all day would otherwise spend that on every commit, on the Mac the owner is working on. `lervo knowledge lint` checks the present files at once when someone needs that.

### Failure meaning

- An unreadable or invalid entry counts as none recorded.
- Coordinates that cannot be read match no entry, so the entry is shown as `earlier`.
- A failed background recording keeps the earlier entry and its time on display. The resident tries again after an hour. Until then attention shows why as `knowledge_lifecycle_recording_failed` ([report contract](../../../specifications/execution/operating-attention/report-contract.md)), with the code of the failure and the times of the first and the latest one. The first version dropped the cause, and a repository whose recordings all failed looked like one that was not refreshed (`pli_42d80b6b6e4fb654333acb2e`).
- A recording during which the repository changed describes no single state, so it is discarded and the earlier entry stays. That includes a file that was put back before the recording ended: the revision is then the same at both ends, but a step may have read the other bytes. The captures at both ends, which `packages/orchestrator/src/index.ts` exports with their comparison, therefore also compare `writes`, which differs after any write to a file of the revision, and the commit HEAD names, because some findings read the history. A file that the scan read and the revision leaves out must still hold the bytes the scan read. The same holds for the inspection of a command, which answers but records nothing. These changes stay unseen when they are undone before the recording ends:
  - A folder that the scan could not enter for a moment, because it was moved away or held a `.git`. No file in it was written.
  - A HEAD that moved away and back.
  - Outside the files of the revision, a file that came and went that only a step read, and a file that was missing while the scan ran.

  The resident tries again at the first refresh at least ten minutes later. A repository that changes during every recording therefore costs at most six recordings an hour, about 100 s of CPU in this repository.

- An inspection whose staleness findings were judged without the settled freshness answers is not recorded (`pli_cbcbfd75ec4c7d91ada77984`). A store that is closed or damaged for a moment leaves the files as they were, so an entry from that moment would have stayed the present one and named documents that a review had settled. The command that asked still gets the findings, with the advisory `document_settled_answers_unreadable` first. A background recording ends as `not_recorded`, and its code names why the answers went unread.
- A recorded time in the future tells no age, so the repository's entry counts as due. The attempt limits above still apply.
- A materialization transaction in progress still makes the lifecycle `unavailable`.

## Consequences

- After a commit, attention costs about what it costs without one. The knowledge lifecycle no longer adds a repository scan to a command.
- While a resident runs, an entry that no longer matches is replaced at the first refresh after it is an hour old. An unchanged repository is refreshed every 15 minutes (ADR-0595), so the usual limit is about an hour and a quarter. A held repository is refreshed once an hour (ADR-0595), so its usual limit is about two hours.
- There is no fixed upper limit. The report always gives the time the entry was recorded. These add to its age:
  - A discarded recording adds 10 to 25 minutes. In a held repository it adds about an hour, because the next refresh comes only then.
  - A failed recording adds an hour, and up to one more refresh interval.
  - A refresh that finds another repository's scan running skips the recording, which then waits for the next refresh.
  - Without a resident, nothing replaces the entry.
- A recorded time in the future is corrected only for the repository's own entry, which the resident writes again. A linked worktree's own entry with such a time counts as newer than the repository's, so attention there keeps showing it until that time passes or the worktree records again.

## Verification

- `apps/cli/test/operating-attention-lifecycle-evidence.test.ts`: a file change after the first read gives `earlier` and collects no sources, and a linked worktree with its own change shows the repository's entry without inspecting.
- `apps/cli/test/terminal-knowledge-lifecycle-cache.test.ts`: a report gets the entry with its time and whether it is current, and the exact read still refuses it.
- `apps/cli/test/resident-projection-prefetch.test.ts`: the hour, one attempt an hour after a failure, ten minutes after a discarded recording, a recorded time in the future, and one scan at a time.
- `apps/cli/test/terminal-knowledge-lifecycle-recording.test.ts`: a recording whose revision the files moved past keeps nothing and says so, and one that matches is kept. Nothing is kept either when the layout or a document was put back, a file was written again as it was, or a document came and went.
- `apps/cli/test/knowledge-lifecycle-recording-attention.test.ts`: a passed file limit, a closed folder, and an unread policy each show a different code, and the next recording that is kept removes it.
- `apps/cli/test/operating-attention-projection.test.ts` and `apps/cli/test/repository-health-lervo-debt.test.ts`: `earlier` is neither current nor complete.
- Source bundles of both versions, alternated on `~/Lervo/lervo` on 2026-12-24 with an entry for another revision (load 9 to 12): before, 36.9 s and 27.7 s (34.2 s and 28.7 s of CPU). After, 6.5 s and 4.7 s (6.4 s and 5.5 s of CPU). Both reported 84 items. These times include folding the whole work ledger, because the bundles have no kept fold of their own; the installed command has one.
- The installed 0.105.11 on the same day, measured without this change: 16.8 s with no matching entry, and 0.75 s and 0.77 s with one. The installed time after this change is measured once it is released.
- One background recording took 19.3 s and 16.5 s of CPU, with at most 0.38 s of event-loop delay. It found the same issue code and the same number of advisories (7) as an inspection that read the 73,172 execution-event sources. The process peaked at 0.94 GB of memory.
- What a recording adds to the installed resident's memory (0.105.14, one process serving nine repositories, 2026-12-24 KST). Two recordings of this repository were seen:

  | Recording written                               | Sampled every | RSS before | Highest RSS sample | RSS after            |
  | ----------------------------------------------- | ------------- | ---------- | ------------------ | -------------------- |
  | 13:24:37, an hour after the last one            | 10 s          | 743 MB     | 1,020 MB           | 768 MB, 38 s later   |
  | 12:23:42, 13 minutes after the resident started | 15 s          | 1,225 MB   | 1,852 MB           | 1,026 MB, 44 s later |

  The first is within what the resident does without a recording: 97 to 1,536 MB in the 57 minutes before it. The second rose by more, but other repositories were recorded and maintained in the same minutes after the start, so how much of it the recording caused is unknown. The recording stays in the resident on this evidence.
