# Repository health projection

The existing `lervo application attention --json` result adds `health`, a
`RepositoryHealthProjectionV1`. Compact terminal turns read the same private
`.lervo/state/repository-health.json` file. [ADR-0535](../../../decisions/execution/applications/0535-project-core-health-with-actor-owned-attention.md)
owns this change. The report digest binds the projection when present.

## Publication and reading

Schema 1 requires `kind: repository_health.projection`, `observedAt`, the exact
repository snapshot revision (including working bytes), and seven measures.
Each measure carries `value`, `observedAt`, `validUntil`, `source`, `coverage`
(`complete`, `partial`, `unknown`), `status` (`within_target`, `gap`, `unknown`),
and a nullable reason. An unknown measure has a null value. Partial observations
retain only verified portions and explicitly name missing evidence.

The resident computes health without providers or lint, in a process of its own,
`lervo knowledge worker --projections`
([ADR-1110](../../../decisions/knowledge/maintenance/cycle-observation/1110-refresh-repository-health-in-a-process-of-its-own.md)).
Successful, skipped and failed cycles offer a refresh after their heartbeat write,
and none waits for it. The background path reads the current
workstream file within its 64 KiB bound and at most 10,001 typed
`workstream.snapshot.recorded` events. The overflow read cannot establish complete
provenance. Missing state, missing artifacts, mismatched committed snapshot
coordinates or incomplete provenance produce unavailable workstream coverage;
this path never recovers state. The existing compact
`verifiedCurrentWorkstream` path still scans events and can restore missing state.

The health reader reads at most 64 KiB, validates schema and repository revision,
and checks per-source timestamps. It also reads the bounded resident heartbeat
projection: at most 64 rows. A running resident preserves convergence through
the resident's 15-minute reconcile ceiling when it is stopped (`attention`,
`waiting` or `stopped`) exactly when the recorded resident was. `idle`, `running`
and `busy` alternate every cycle, so a change among them keeps the measure.
A resident that stopped or recovered since the projection, or missing, stale or
future hosting, yields unknown ([ADR-0811](../../../decisions/execution/applications/0811-keep-convergence-while-the-resident-only-changes-activity.md)). This read proves
hosting only and cannot renew the convergence observation. No health read scans
events, invokes providers or lint, or repairs state.

Only a running resident prepares the projection, and each preparation reads the
convergence state again from the queue in the event store. A full cycle can wait
for other repositories longer than its own observation is valid, and the queue
stays readable meanwhile. The repeated read resumes from the last event it read,
writes nothing, and keeps the scan time of the last full cycle, because only a
cycle scans the repository. The debt now is therefore unknown, and the newest
count stands beside it with its time
([ADR-1213](../../../decisions/knowledge/maintenance/admission/slot/1213-finish-a-convergence-round-after-its-layout-plan-and-write-no-plan-an-agent-declined.md)).

The observation time is when the resident last moved, not when it read the queue.
Preparation runs on a timer, also while a cycle is stuck, so it proves only that
the process runs. A cycle or continuity turn moves when it passes a boundary
between its steps; a resident without work, or one that waits for the host's
full-cycle admission, moves all the time. A stuck cycle, or a single step longer
than 20 minutes, therefore makes convergence unknown with reason `source_stale`.
A stopped resident prepares nothing, so its last projection expires. A queue that
cannot be read leaves the last cycle's observation with its own age.

The whole projection and convergence observations expire after 20 minutes.
Staleness evaluation, freshness cycle and capture evidence expire after 24 hours;
resident heartbeat evidence expires after 120 seconds. Future timestamps are
unknown. Missing, unreadable, invalid, stale and changed-revision projections
have explicit reasons. An old file is never healthy by default. Terminal turns
accept a changed-revision projection inside the 20-minute window and label its
age `before the latest repository change`; operating attention keeps the exact
revision. The resident offers a refresh after each observation and checks every
minute, one refresh at a time ([ADR-0555](../../../decisions/execution/applications/0555-keep-operating-signals-visible-and-honest.md)).
It refreshes only when the projection's inputs changed, or after 15 unchanged
minutes; a held repository refreshes when held and then hourly ([ADR-0595](../../../decisions/knowledge/maintenance/0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md)).
The input check reads Git metadata files and the event head hash without a Git
process, so a working-tree-only edit waits for the age bound; a failed refresh
waits 1, 2, 4 and 8 minutes, then 15 ([ADR-0597](../../../decisions/knowledge/maintenance/0597-keep-idle-and-non-owner-residents-off-the-repository.md)).

The resident decides when, and one process beside it, `lervo knowledge worker
--projections`, does the refresh, so no repository's cycle holds it up. That
process serves every repository of its resident, one refresh at a time in the
order they were asked for, and ends with the resident. A cycle offers a refresh
and does not wait for it, so a refresh that is slow or never ends makes the
health of the repositories behind it late, but not their upkeep. Nothing ends
such a refresh. Once it was asked for 10 minutes ago, the resident's log says so
as `health_refresh_slow`, with the repository that holds the process, for how
long, and how many wait, and again when that time has doubled. A refresh whose process
ended fails with `health_refresh_process_ended` and its exit code or signal, and
the next one starts another process. `apps/cli/src/resident-projection-process.ts` holds the
process on the resident's side and `apps/cli/test/resident-projection-worker.test.ts` runs the
refresh inside it ([ADR-1110](../../../decisions/knowledge/maintenance/cycle-observation/1110-refresh-repository-health-in-a-process-of-its-own.md)).

launchd runs the resident as background work, which a busy Mac gives next to no
core. On macOS the refresh process runs at utility priority, one band above that and below
what the owner runs, as `apps/cli/src/resident-projection-launch.ts` says; the resident and
its cycles stay ([ADR-1126](../../../decisions/knowledge/maintenance/cycle-observation/1126-give-the-health-refresh-a-core-and-say-why-health-is-late.md)),
except that a verification suite that failed or timed out there runs once more outside that
band ([ADR-1151](../../../decisions/knowledge/maintenance/cycle-observation/1151-judge-a-suite-that-failed-in-the-background-band-once-more-outside-it.md)).

The resident records each refresh in `.lervo/state/repository-health-refresh.json`
(`apps/cli/src/repository-health-refresh-record.ts`): `schemaVersion: 1`, `askedAt`,
`endedAt` (null while it waits or runs), `failure` (null, or the `code` and time
`at` of the last failure, kept until a refresh succeeds), and `succeeded` (null, or the
`askedAt` and `endedAt` of the last refresh that ended well). It holds no message and no
path. The file is private, at most 1 KiB, and replaced whole. When it cannot be
written, the refresh goes on and the resident's log says `Record of the repository
health refresh failed`.

A reader that finds the projection older than 20 minutes, missing, or unreadable adds
`refresh` to it, with `state`, `code`, `since`, and `tookMilliseconds` (null but for `slow`),
and the compact section says it in one line that starts with the code. The first row that
holds is the one told:

| `state`                | `code`                      | Meaning                                                                                                     |
| ---------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `resident_unread`      | the failure's own code      | Whether a resident runs could not be read, so no record is believed.                                        |
| `resident_not_running` | `resident_not_running`      | No resident runs, so nothing refreshes health.                                                              |
| `unrecorded`           | `health_refresh_unrecorded` | The record is missing or does not read.                                                                     |
| `unfinished`           | `health_refresh_unfinished` | The refresh asked for at `since`, 10 minutes ago or more, waits, runs, or was cut off.                      |
| `failed`               | the failure's own code      | The last refresh that ended failed, at `since`; another may run.                                            |
| `slow`                 | `health_refresh_slow`       | The last one, asked for at `since`, ended well 10 minutes or more after that, and less than 15 minutes ago. |
| `unfinished`           | `health_refresh_unfinished` | The refresh was asked for less than 10 minutes ago, and none of the above holds.                            |
| `not_asked`            | `health_refresh_not_asked`  | The last one, asked for at `since`, ended well; none followed.                                              |

The published file never holds `refresh`.

A singleton private `.lervo/state/repository-health-generation.sqlite` counter
is claimed before source reads. Publication rechecks this generation and renames
one private temporary file atomically in the same SQLite write transaction.
A newer computation fences every older one, including overlapping host and watch
resident processes on the same checkout. An unchanged repository snapshot
revision is also required. A failed or superseded computation leaves the old
file to expire. The counter has one row; the projection replaces one file.
There is no event, history directory or append-only collection.

## Measures

- **Convergence:** the queue state read at preparation, live heartbeat, recorded
  stage stops and continuity findings. State, reason, stop time, resident state, actor and
  recovery condition remain distinct. Repeated same-reason stage events retain
  the first stop time. Missing recovery is `none recorded`, with an inspect command.
  An empty queue does not prove that the repository is unchanged. When the resident
  is `running` or `busy` and the last full cycle scanned more than 20 minutes ago,
  a measure within target is partial with reason `repository_scan_pending`.
  When the convergence fence reports `waiting_owner`, `yielding`, or `contended`,
  the measure reads the owner peer's published continuity observation instead of
  local stage records, reporting `owner_elsewhere` and `resident on <host label>`.
  It reports a gap only when the owner's resident state is `attention` or `waiting`,
  with reason `owner_resident_<state>`. A missing, older-than-90-minute, or future
  owner observation is unknown with `owner_observation_missing_or_stale`; a local
  record never substitutes for it ([ADR-0548](../../../decisions/execution/applications/0548-report-convergence-where-it-runs-and-record-when-stops-are-shown.md)).
- **Longest stop:** the stop ledger, folded from every stage record, closes an
  episode on recorded progress or resolution. Future events cannot open or close
  an episode until the clock reaches them. The measure names the longest stop that
  was still open at some point in the last seven days, so a long stop that ended
  does not leave health once it recovers
  ([ADR-0852](../../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md)).
  Stop duration does not establish reporting. Whether the stop was shown is read
  from `terminal.context.prepared` events: the first one inside the stop that
  carries `convergenceStopShown` gives `reportedAt` and the time until it was
  shown, and a stop with no such turn reports its whole duration as unreported.
  A stop that started before the eight-day activity window, or a prepared turn
  inside it written below schema 27, keeps both null with
  `attention_appearance_unrecorded` and renders `reporting unknown`. Activity that
  was not all read keeps both null too, with `event_history_unavailable_or_bounded`,
  while the stop itself keeps its value.
- **Freshness:** current-HEAD staleness evaluation and cycle summary are independent.
  Evaluation carries nullable verificationDue/evaluated/unevaluated/unknown counts plus
  `evaluationObservedAt` and `evaluationValidUntil`. Cycle carries nullable
  stale/safety/review/refreshed/blocked fields, first safety path, `cycleObservedAt`
  and `cycleValidUntil`. The reader expires each portion independently. Missing,
  changed-HEAD or stale evaluation preserves a valid cycle summary, and vice
  versa. The aggregate is partial when one portion is unknown and wholly unknown
  only when both are unknown. A cycle never supplies an evaluated denominator.
  Under store authority the stage runs in the knowledge store view, so health reads
  both there, names the view's files as sources, and judges the evaluation by the
  view's HEAD (`apps/cli/src/repository-health-freshness-source.ts`). When the
  checkout's HEAD moved after the view's last sync, the evaluation is of an older
  revision and is unknown with `freshness_view_behind_head`; the cycle's own counts
  stay, with their time.
  Since [ADR-0887](../../../decisions/knowledge/documents/freshness/0887-compare-trees-in-the-resident-check.md),
  `stale` is the cycle's findings, equal to `cycleStale`; `verificationDue` counts the
  documents, records included, whose last verification no longer covers HEAD.
  Since [ADR-0716](../../../decisions/knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md),
  the staleness evaluation no longer decides a gap, because the stage acts on the
  suspicion queue instead. The cycle adds `suspicionQueue`: findings, unchecked
  changes, dropped suspicion sets, the resident check's status, and
  `stalledMilliseconds`. That value is set when the last cycle had findings, left
  its fence open, and no cycle followed for 6 hours. A gap comes from cycle
  findings, safety or review counts, a block, Lervo debt, a stall, a resident
  check that could not finish, a range of the resident left unchecked at any age
  (`residentUnchecked`), a range of the resident dropped for capacity
  (`droppedResident`, null when an older store did not say whose misses it
  dropped) until a check from the view's covered HEAD covers it
  ([ADR-0932](../../../decisions/knowledge/documents/freshness/0932-check-a-lost-resident-range-from-the-covered-head.md)), or another change left unchecked within the last day
  (`lastUncheckedAt`). An unknown value counts as a gap; `unchecked` and
  `dropped` are null when their stores exist but could not be read
  (`apps/cli/src/repository-health-freshness.ts` decides the gap). Older misses of a gate
  stay counted but are no gap alone: the resident checks those changes, though
  some records can never be matched to that check. The line reads, for example, `Lervo health: 2 freshness findings,
1 changes unchecked; freshness cycle. The stage has not run for 8h (resident
checked); see lervo knowledge convergence status.`
- **Lervo debt:** every change Lervo holds as its own debt ([ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)).
  Attention items in state `lervo_debt` supply held freshness candidates and
  findings, held capture, canonicalization candidates the reviewer deferred
  twice, continuity, unverifiable or contended convergence ownership, held superseded
  commits, a base branch that is held or was moved, document proposals that are
  old or could not be checked, owner rules that differ from a section they cite,
  replica divergence, held foreground
  effects, and approvals that stored workstream snapshots still record. The
  maintenance observation supplies `knowledge_sources_parked`. The Node health
  snapshot supplies supervision and workstream replication components in status
  `lervo_debt`, each with the time its reason was first observed. The value
  carries the total count, the oldest start and its age, the most frequent reason,
  at most 16 per-source summaries, and at most eight missing credentials.
  Coverage is partial when an attention source is unavailable or the report was
  truncated. None of it is owner work.
- **Deferred documents:** the provider-free layout plan supplies
  `semantic_classification_pending` count, at most 32 relative paths and exact
  omissions. First-seen time is unrecorded, so age is unknown. Partial layout
  coverage cannot establish zero.
- **Broken links:** the link web over current Markdown gives broken links,
  amendments not linked back, and unlinked canonical documents
  ([ADR-0551](../../../decisions/knowledge/documents/links/0551-measure-the-document-link-web-deterministically.md)).
  Background health prefetch keeps these answers in the relation web's store and
  brings them to the files that changed since its last look
  ([ADR-1069](../../../decisions/knowledge/documents/links/1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md)).
  The first two findings are gaps, and so is an unlinked document without a kept
  reason to stand alone
  ([ADR-1108](../../../decisions/knowledge/documents/links/1108-give-the-documents-nothing-links-to-somebody.md)).
  Unlinked documents have a line of their own: how many, how many more stand
  alone for a reason, and who is asked. That is the open work record, the owner's
  delegate, the turns that change a file, nobody yet, or unknown with its code.
  Counts older than one day are
  unknown. Amendments not linked back follow
  [ADR-0880](../../../decisions/knowledge/documents/links/0880-count-a-missing-back-link-by-the-planners-own-answer.md).
  When the store cannot be brought to the checkout, the whole measure is unknown
  with `relation_web_stale`.
  This measure never invokes lint.
- **Find:** the reader folds every stage record into a stop ledger of open stops
  and every stop that closed in the last eight days, and keeps every per-turn activity record of the
  last eight days in a reduced form. Each part has its own completeness, and
  Find reads only the activity's. A full read pages activity back from the head
  until a whole page is older than the window, so the 250,000-event scan bound follows the window,
  not the store's age; overflow or failed reads are unknown ([ADR-0804](../../../decisions/execution/grounding/0804-bound-health-history-by-stages-and-the-activity-window.md)). It establishes recorded last injection, seven-day
  reference/preparation counts, and terminal turns with selected documents and
  path citations, with the turns whose last message was unavailable counted
  apart as unknown. Either managed injection with references or terminal selection
  with citations proves Find ([ADR-0550](../../../decisions/execution/grounding/0550-measure-find-on-terminal-turns-and-replay-past-changes.md)).
  The last replay over past changes adds recall and precision. The governance
  check adds, over seven days of turns that changed a canon-named path, how many
  ran no knowledge query and how many missed the selected canon that governs the
  change, each with its unknowns apart
  ([ADR-0852](../../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md)
  section 5, amending [ADR-0552](../../../decisions/execution/grounding/0552-check-changes-against-the-canon-that-names-them.md)).
  When those counts began less than seven days ago, `countedSince` and the Find line say how far
  back they reach. When the knowledge policy does not read, the index keeps the last known
  record folders and Find is partial with `knowledge_policy_unreadable`. Future events are
  excluded. No local injection event means `last recorded injection unknown`; it
  cannot prove no injection occurred. Complete recorded counts may be zero.
  Prepared, injected, referenced and used remain distinct.

## Actor and authority

Attention retains typed fields and source guidance in `recordedInstruction`.
Attribution adds actor, consequence, recommendation, exact inspect command and
waiting age. Unrecorded or future waiting times have unknown age. Stale items
retain their re-verification `instruction` for existing consumers. Attribution
proves neither a running worker nor permission for an effect.

Under ADR-0561 an attention item requires the owner only for what Lervo must not
or cannot do itself, such as changing the owner's own file or restarting the
owner's process. A convergence ownership item requires the owner only for a
hand-written owner file that still names the retired Hub, with consequence
`owner_host_file`. These items are notices that never block the stages that do
not need them. A held review, settled decision, provider failure,
classification task, recorded workstream approval, or ownership contention
belongs to its named resident, reviewer, proxy, publisher, coordinator, or
working agent. Workstream blockers remain blocking without making the owner
their default actor.

Freshness classification covers every candidate before the 256-item attention
return cap. `summary.byKind` and total/user-action/omitted counts reflect that full
classification. Credential notices sort first. Exact review commands and
`lervo knowledge freshness status` retain an inspection path beyond the cap.

## Compact rendering

Healthy output is empty. Each gap is one `Lervo health:` line naming its actor or
recovery condition. Unknown and partial measures share one collapsed unknown
line that names each reason once; too little room leaves only the measure names. The first line carries projection age. Raw event counter dumps stay in
JSON. Lervo debt is one line with its count, oldest age, most frequent reason, and
the three oldest sources; details stay in `lervo application attention --json`.
A missing credential adds one notice line naming the first recommendation and
its inspect command.

When a verification command caused a convergence stop, `failureOutput` holds the end
of what the command printed. That stop comes before the debt line, because someone
has to fix the command, and one line per stream follows it
([ADR-0921](../../../decisions/knowledge/maintenance/cycle-observation/0921-show-what-a-failed-verification-command-printed.md)).
The lines say when the command printed nothing or when a stream could not be read.
`apps/cli/src/repository-health-projection.ts` puts the output in the projection, and
`apps/cli/src/repository-health-format.ts` shortens it to the room left in the section.
That file only counts for the line that says Find is unproven; its wording is the
message `health.find` in `packages/message-catalog/src/messages.en.json`.
`apps/cli/src/repository-health-validation.ts` refuses a cached health file whose fields
do not have these shapes.

Currently read workstream approvals replace the cached workstream debt source.
A missing, stale or changed-revision health file cannot hide a currently
observed recorded approval, and a settled one does not reappear through the
cache.

The health section is at most 520 UTF-8 bytes, including newlines, age and
omissions. Whole lines and inspect commands survive; omitted lines point to the
full JSON. The complete compact context remains bounded to 4,096 bytes. These
are prepared bytes, never proof of delivery, acknowledgement or resolution.

The private projection and generation state exclude prompt bodies, provider
output, document contents, credentials, absolute host paths and platform-specific
coordinates. There are two exceptions: a command's own message in `failureOutput`
can name a path, and `outdatedWorktreeHooks` names worktrees. Both files are
rebuildable state, never canonical authority.

## Old hooks in linked worktrees

A linked worktree can hold a hook that runs its own old code, or hooks that a
cut-off write left half changed, and such a hook cannot say so. The sessions of the registered repository say it instead, without being
asked. The projection carries the optional field `outdatedWorktreeHooks`: `count`,
and `paths`, at most 16 absolute worktree paths, both from the attention item
[`linked_worktree_hooks_outdated`](report-contract.md). The field is absent when no
worktree is known to need a repair, also when Git could not list them; the item
says which of the two it is. `count` covers the interrupted and the outdated ones.

A prompt looks again at the named paths only, by the marker of a cut-off write and
by file size, and then prepares one
line of at most 360 bytes after the health section: the count and the command for
the first worktree. A worktree updated since the projection is no longer counted.
When the command does not fit, the line points to
`lervo application attention --json` rather than cutting it.
`apps/cli/src/linked-worktree-hook-line.ts` owns the field and the line. No line
appears while the projection is missing, stale or refused; health is unknown then.

This reaches only what the host knows:

- A separate clone that was never registered is not listed, so nothing names its
  old hook unasked. `lervo application attention` and
  `lervo upgrade --apply --root <clone>` work there when someone runs them.
- A session whose only Lervo context comes from the old hook hears nothing from it.
  Sessions in the registered repository, and in its worktrees with a newer hook, do.
