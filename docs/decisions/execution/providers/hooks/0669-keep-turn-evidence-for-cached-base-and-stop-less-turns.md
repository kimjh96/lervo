# ADR-0669: Keep turn evidence for cached-base and Stop-less turns

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0645](0645-answer-an-unserved-prompt-from-the-cached-base.md) ("What such a turn does not record" and its consequences for turn evidence)
Amended by: [ADR-0862](../../grounding/0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (settling a turn without a Stop also runs the governance check)
Related: [ADR-0650](../../../distribution/0650-raise-the-event-writer-target-to-schema-16-after-its-readers.md), [context, reference, and turn evidence](../../../../specifications/execution/events-and-privacy/terminal-observations/context-reference-and-turn-evidence.md), [event envelope compatibility](../../../../specifications/execution/events-and-privacy/event-envelope-compatibility.md)

## Context

On 2026-11-29, during 30 minutes of concurrent team turns in the ADE, 55 prompts fell back to the cached base: 43 `declined_busy`, 10 `unreachable`, and 2 `no_server`. Under ADR-0645 such a turn prepares no context, and its Stop records nothing. The only trace is `terminal.context.base_delivered`, which has no session link and is recorded only when the server drains the launcher's `.unserved` markers. That day 69 markers were still waiting.

Two gaps follow:

- **The cached-base turn itself.** Nothing says which session it belonged to, which base it got, or that it ended.
- **A turn that ends without a Stop.** Claude runs no Stop for an interrupted turn. Schema 12 settles such a turn at the same session's next prepared prompt or session start, so a run of cached-base prompts delays that settlement. A session that never returns, as after a crash, leaves its turn open until the marker expires after six hours, and then nothing records it.

An earlier attempt, 96d2a2739, had the cached-base Stop request the interrupted turn's settlement. b4da43e03 reverted it, for these reasons:

- The request had no snapshot of the moment the turn ended, so the worker took one when it ran. That snapshot included the cached-base turn's edits, and possibly later turns' edits, and credited them to the interrupted turn.
- The next prepared prompt wrote a request for the same turn with its own snapshot. Which request the worker met first decided the turn's ending and its change. That decision depended on timing, so the record was not reproducible.

## Decision

Event schema 17 adds the records below. This release ships the readers, and every writer stays behind the writer version, as ADR-0650 requires. The automatic writer target stays at 16.

1. **A cached-base turn gets its own record, `terminal.turn.cached_base_observed`.**
   - The record claims only that the launcher delivered the cached base: `contextStatus: cached_base_delivered`. It also carries the base's content digest, its preparation time, the time it was delivered, and why the server did not take the prompt (`no_server`, `unreachable`, or `declined_busy`).
   - It records no selection, loading, or use. `providerInjectionStatus` is `unobserved` and `providerUseStatus` is `unknown`, as on `terminal.context.prepared` (invariant 3).
   - Its run and session are the session's unmanaged coordinates (`ses_unmanaged_<digest>`), with `providerSessionDigest`. So it joins the session's other turn records, which `base_delivered` cannot.
   - To provide those facts, launcher version 9 writes the session's turn file as `{"reason","age","digest"}`: the fallback reason, the base's age, and the SHA-256 of the bytes it printed. The file's modification time is the delivery time. Older launchers leave the file empty. A Stop that finds it empty records no cached-base turn, as before, but the file's time still dates the prompt for point 3.
2. **The Stop records it.** The Stop still answers `{}` and keeps its conversation block reason. It records the cached-base turn when the session's turn file is newer than the session's latest prepared context, or when the session has no prepared context at all.
   - The work is to read a file of at most 256 bytes, open the store, and commit one transaction. It runs no Git and takes no snapshot. It counts against the Stop's hook budget at the `event_commit` stage.
   - A Stop the server cannot take never uses the cached base (`cached()` answers prompts only), so it runs in process. The runtime load is the slow part of that path, and it is the same load every in-process Stop already pays.
3. **That Stop also settles an interrupted turn of the same session.** The open turn is settled when all of these hold:
   - the session's open-turn marker was opened before the cached-base prompt was delivered;
   - the marker names the same checkout;
   - nothing records the turn yet.

   The turn is recorded as `terminal.turn.observed` with `ending: next_prompt`, in the same transaction as point 1, and its marker is removed. The record is dated when the cached-base prompt was delivered, which is when the turn ended, not when the recording hook ran. A prepared prompt or session start that finds a cached-base prompt after the marker opened records the same record inline instead of writing a settlement request. In both paths only the same session's marker counts, so another session's prompt, session start, or Stop never settles the turn.

4. **A record says unobserved when it did not observe.** Schema 17 lets `terminal.turn.observed` carry `repositoryObservation: unobserved` with a reason:
   - `cached_base_boundary`: the turn ended at a cached-base prompt, which took no snapshot.
   - `no_end_snapshot`: the turn expired.

   Such a record omits the revisions, `repositoryChanged`, and the final workstream. It has `lifecycleStatus: not_inspected` and `completionResult: not_checked`. It has no `repository.change.completed` and no skill assessment, because the transcript range of the turn is not bounded. A reader must show the change as unobserved, never as unchanged. The cached-base turn's own record uses `repositoryObservation: unobserved` with `no_prepared_snapshot`.

   This also answers why b4da43e03 reverted 96d2a2739: the reverted path guessed the turn's end by taking a snapshot when the worker ran, and this decision takes no such snapshot.

5. **A turn whose session never returns expires.** An open-turn marker older than six hours, the existing marker bound, is recorded at the next prepared prompt in the same repository as `ending: expired` with `no_end_snapshot`, and then removed. The record is dated when the marker opened plus six hours.
   - This is a deadline, not a settlement by another session: it never fires before six hours, and it says the turn's end was not observed.
   - Marker reads now hide a marker older than six hours and delete it only after 24 hours, so a read in between does not remove it before the sweep records it.
   - A repository with no prepared prompt within those 24 hours records nothing for the turn.
   - The sweep reads every marker, so it records nothing when that read fails: more than 128 markers, or one malformed entry. A session that prompts again meanwhile then replaces its expired marker, and that turn gets no record.
6. **One record per turn.** Every record has a deterministic event ID, and each writer appends only if that ID is absent, inside the transaction.
   - A settled, cached-boundary, or expired record of a prepared turn uses `settledTerminalTurnEventId(contextEventId)`, the ID the schema-12 worker already uses. The first writer wins, and the others add nothing.
   - The cached-base turn's ID derives from the session digest, the delivery time, and the base digest. A retried Stop, or a served Stop followed by an in-process one, records once.
   - A Stop whose prepared turn already has such a record adds no second turn record. It still runs the lifecycle inspection, the worker's checkpoint and Stop gate, and its stage observation. It skips only the turn record and what derives from it: references, the repository change and its knowledge job, the skill assessment, the ADR-0552 governance check, and host context outcomes. A turn that runs longer than six hours can be expired by another session's prompt, and its real Stop must still gate.
   - The cached-boundary record has the same payload and time in every path, because it reads only the context event, the marker, the delivery time, and the fixed values above.
   - A hook can read the turn file while the launcher is still writing it. When its content does not parse, the delivery time still counts and only the content is unknown, so the prompt path records the cached-boundary turn instead of requesting a schema-12 snapshot.
7. **Readers first.** Schema 17 is added to `readableEventSchemaVersions` in the CLI, the Node, the Hub, and the hook runtime. Schemas 1 through 16 reject the new type. `terminalTurnObservedBeforeV17` makes the envelope refuse `expired`, `not_inspected`, and `repositoryObservation` below 17, because the payload schema ignores the envelope version. The terminal coverage report accepts `not_inspected` as a lifecycle status, so one such record does not fail the whole report. Each writer checks that the repository's selected writer is at least 17, and below that it behaves as before.
   - **A v0.72.0 reader in the rollback window.** This release writes no schema-17 event, because the target stays at 16, so a rollback to 0.72.0 meets none.
   - **Local state in the rollback window.** A 0.72.0 runtime only reads the turn file's time, so the new content changes nothing for it. It deletes markers at six hours, as before. No new settlement request shape exists, so its worker meets nothing it would drop.
   - **Raising the target.** A later release that raises the target to 17 activates only when every configured reader reports 1 through 17. It must also raise the host's rollback floor to the first release that reads 17. After that, a 0.72.0 reader would refuse the history as `event_schema_unsupported`.
8. **No content enters the record.** Every new payload is closed. It holds digests, closed codes, counts, and times, and never prompt text, the base's text, file paths, or file content. The screen drops any other field.

## Consequences

- A cached-base turn that reaches its Stop becomes a session-linked record once the writer selects 17. A cached-base turn that never reaches a Stop is counted only by `base_delivered`. The turn file keeps only the latest delivery, so a later cached-base prompt replaces an earlier one whose Stop never ran.
- An interrupted turn followed by a cached-base prompt is settled at that prompt's Stop, not delayed to the next prepared prompt. Its change is unobserved, not credited with the cached-base turn's edits. ADR-0645's consequence that the next prepared prompt credits those edits to the interrupted turn no longer holds at 17.
- Edits made during a cached-base turn belong to no turn, as before. The next prepared prompt's snapshot includes them.
- Settled records of hosted ADE sessions still carry null workspace fields and `ses_unmanaged_` coordinates, while launches use `ses_hosted_`. This decision does not change that.
- The launcher's version rises to 9 and stays within its 16 KiB bound.
- Raising the writer target to 17 is a follow-up release step, after the Hub reports 17.
- The receipt of a Stop that arrives after its turn was settled points at the settled record, whose `occurredAt` differs from the receipt's. `inspectTerminalRuntimeActivation` therefore shows that provider's Stop as `not_observed` until its next regular Stop. This happens only after an expired or already-settled turn and clears by itself.

## Verification

- A cached-base Stop at writer 17 records one `terminal.turn.cached_base_observed` with the base digest, preparation time, and reason, and no selection or use. A repeated Stop adds nothing. At writer 16, and with an empty turn file, it records nothing.
- That Stop settles the same session's interrupted turn with `ending: next_prompt` and an unobserved change. A later prepared prompt adds no second record. Another session's prompt or cached-base Stop leaves that session's turn open.
- A marker older than six hours is recorded as `expired` by another session's prepared prompt. A younger one is not. A Stop after an expired record adds no turn record, but still records its stage observation with the lifecycle inspection.
- The Stop path and the prompt path date the cached-boundary record at the delivery time. A half-written turn file still settles the turn inline, with no settlement request.
- The terminal coverage report reads a schema-17 record with `lifecycleStatus: not_inspected`.
- The envelope refuses the new type below 17, and refuses `expired`, `not_inspected`, and `repositoryObservation` below 17.
- No recorded event contains the prompt text, the base's text, or any file's content.
