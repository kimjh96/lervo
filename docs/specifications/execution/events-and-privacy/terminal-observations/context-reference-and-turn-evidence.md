# Context, reference, and turn evidence

`terminal.context.prepared`, `terminal.reference.observed`, and `terminal.turn.observed` retain:

- Opaque IDs and domain-separated request and retrieval digests.
- Typed grounding status, workflow/source/subject/provider identifiers, and bounded reason codes.
- Candidate counts, repository-relative coordinates, hashes, assurance, freshness, lifecycle state, and reference availability.
- Prepared and final repository revisions and the derived changed flag.
- Final verified workstream ID, revision, and snapshot hash.

Direct unmanaged prompt preparation uses grounding reason `unmanaged_terminal_retrieval_only` with empty semantic-action coordinates. The preparation event distinguishes candidate selection, hash-bound loading, hook preparation, provider injection (`unobserved`), and provider use (`unknown`). Hook-side preparation never establishes delivery or use.

Under [ADR-0541](../../../../decisions/execution/grounding/0541-bind-agent-queries-to-the-turn-and-observe-path-references.md), preparation also records optional `selectedPointers`, at most three `{ path, contentHash, kind }` entries. Kinds are `skill`, `decision`, and `instruction`. Only whole pointer lines delivered by compact assembly enter this set. The hook never loads their bodies.

Preparation writes a host-private open-turn marker under `.lervo/state/terminal-integration/open-turns/`. It contains the provider, session digest, nullable turn digest, prepared context event ID, and opening time. Stop removes its own marker. A marker older than six hours is hidden from every binding. At writer schema 17 the next prepared prompt in the repository records it as expired and removes it. Any hook removes a marker older than 24 hours. Reads inspect at most 128 entries and 8 KiB per marker; an unreadable, malformed, unsafe, or over-budget directory yields no query binding. Markers never enter events or publication.

An agent-run knowledge query records one `context.selected` per returned source only when the same open turn resolves before retrieval and before recording. With `CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID` set, that turn is the open marker of the named provider session, whatever other sessions have open; when both name sessions with open turns, nothing binds ([ADR-0553](../../../../decisions/execution/grounding/0553-bind-terminal-observations-to-the-provider-session-and-the-first-turn.md), [ADR-0555](../../../../decisions/execution/applications/0555-keep-operating-signals-visible-and-honest.md)). Without either, the turn is the single open turn. It carries `origin: agent_query`, path-derived `documentId`, source `conceptId`, path, hash, provider digests, and `contextEventId`. Without a provider session, zero or multiple open turns produce no turn selection; with one, a session without an open turn produces none. Recording failure leaves query output and exit status unchanged. The query records at most its 20 returned hits and stores no query text.

At Stop, the selected set is the union of delivered pointers and agent-query selections with matching context, provider, session, and turn coordinates. Repeated selections of a path count once; the latest selection supplies its hash. Each selected path named exactly in the last assistant message produces one `terminal.reference.observed` with `referenceKind: path_mention` and path-derived `documentId`. Source `conceptId` is retained when available. The path must stand alone between message boundaries, whitespace, quotes, backticks, brackets, parentheses, or punctuation. A numeric `:line` suffix is accepted. A substring within a longer path creates no reference.

Existing hash-bound `lervo-ref:` citations against loaded documents retain `referenceKind: output_citation` and their required concept identity. A document with both forms produces one event for each form. `referenceCount` counts reference events. `selectedCount` counts distinct selected paths; `pathMentionCount` counts path-mention events. A path mention is a reference proxy and proves neither reading nor reliance.

For a direct root session, `lifecycleStatus: action_required` may coexist with `completionResult: allowed`: the former is an observed repository finding; the latter means the audit did not claim authority to block provider availability. Attached-worker isolation may still record `blocked`. Empty hook success after an internal failure creates neither an event nor inferred success.

### Turns that end without a Stop hook (schema 12)

Claude runs no Stop hook for an interrupted turn, in the terminal (Esc) or in the ADE. Schema 12 lets `terminal.turn.observed` record how a turn ended in an optional `ending`:

- `stop_hook`: the Stop hook ran. An absent `ending` means the same, so every earlier record keeps its meaning.
- `next_prompt`, `session_end`, `session_start`: the open turn is settled when the same session's next prompt, end, or start arrives.
- `provider_interrupt`: the provider reported the interrupt directly.

The Stop gate checks completion only at a Stop hook. Every other ending therefore records `completionResult: not_checked`, and a Stop-hook ending never does. The event screen refuses any other pairing, so no reader can count a turn the gate never saw as `allowed`. Below schema 12, the envelope refuses `ending` and `not_checked`, so older readers never receive them. The terminal coverage report shows such a turn's completion as `not_checked`.

The writer settles a turn that no Stop hook closed while the writer selects schema 12:

- **Request.** A hook that finds the same session's open-turn marker still open writes a settlement request under the repository's `.lervo/state/terminal-integration/turn-settlements/`. The marker must also name the same checkout, by `executionRootDigest`; a marker from before that field counts for any checkout. The next prompt writes one with `ending: next_prompt` before its marker replaces the old one, and a session start writes one with `ending: session_start`. The hook does nothing else, so a prompt pays only a directory check.
  - Requests are idempotent by the turn's context event.
  - They are bounded as markers are: 128 entries, each expiring after six hours.
  - A request names the session only by its digest. The workspace check derives the writer session from it, so no raw provider session ID reaches repository state.
  - Below writer schema 12 no hook writes one: the prompt reads the writer from its own store, and a session start reads the writer coordinate.
- **Worker.** The hook starts a detached worker from the hook runtime (`settle-turns`). A prompt, a session start, and a Stop each start it while any request waits, so a request whose worker never ran is picked up by the session's next hook.
  - One worker runs at a time. It holds an owner-only lease with its process ID and start time, and a hook launches none while a live lease exists. A lease older than ten minutes, or one whose process has ended, is stale. A lease file that is empty, not JSON, or not a lease, such as one a worker left while writing it, is stale once its modification time is ten minutes old; a lease file that cannot be read is the worker's failure, never a lease another worker holds (pli_5b5e70e6).
  - A request that fails is retried by a later worker and dropped after its third failed attempt. A worker that finds the writer below schema 12, as after an activation rollback, drops every request. Both drops are counted by reason in the directory's `.drops.json`.
  - A run that fails, such as at a lease it cannot write or a store it cannot open, and a request that fails each keep their latest error for the attention report as [`turn_settlement_failed`](../../operating-attention/report-contract.md) until that part succeeds or no request waits (pli_47954897). A lease another live worker holds is no failure.
- **Record.** The worker first looks for a `terminal.turn.observed` that already cites the context event, through the type index. If one exists, as when a Stop recorded but failed to remove its marker, the request settles to nothing. Otherwise it records the turn:
  - The event ID derives from the context event, so two settlements record once.
  - `ending` is the request's, and `completionResult` is `not_checked`.
  - Selections are counted, and `referenceTelemetry` is `unavailable`, because no Stop hook passed the turn's last message.
- **Repository change.** The change is the difference between the turn's prompt-time snapshot and the snapshot of the moment it is settled: the next prompt's prepared snapshot, or a snapshot the worker takes for a session start. So it does not move with what the next turn does meanwhile. Files edited by hand between the interrupt and that moment are attributed to the interrupted turn, and no attempt is made to split them. In a main checkout the change is recorded as `repository.change.completed`, so knowledge jobs see it; a linked worktree records none (ADR-0633).
- **Lifecycle.** `lifecycleStatus` is the lifecycle observed when the turn was settled: the worker inspects it against the turn's prepared expectation. It is the only part that reads live state, so it may reflect the next turn's early edits.
- **Assessment.** The turn is queued for its skill assessment, as a Stop-observed turn is, so the practice-usage projection counts it.
- Below writer schema 12, no request is written, and the next prompt replaces the marker as before.

### Turns whose end was not observed (schema 17)

[ADR-0669](../../../../decisions/execution/providers/hooks/0669-keep-turn-evidence-for-cached-base-and-stop-less-turns.md) records two kinds of turn end that schema 12 could only guess at, or never record:

- **A turn that ended at a cached-base prompt.** The same session's next prompt was answered from the cached base ([ADR-0645](../../../../decisions/execution/providers/hooks/0645-answer-an-unserved-prompt-from-the-cached-base.md)), which takes no snapshot. The first same-session hook that sees it records the turn: the cached-base turn's Stop, or else the next prepared prompt or session start. The marker must have opened before the session's turn file was written, and it must name the same checkout. The record has `ending: next_prompt` and `repositoryUnobservedReason: cached_base_boundary`, and the hook writes no settlement request for the turn.
- **A turn whose session never returned.** A marker older than six hours is recorded by the next prepared prompt of any session in the repository, with `ending: expired` and `repositoryUnobservedReason: no_end_snapshot`, dated when the marker opened plus six hours. It never fires earlier, so another session never settles a turn that could still end on its own.

Both records carry the following:

- `repositoryObservation: unobserved`, and no revisions, `repositoryChanged`, or final workstream.
- `lifecycleStatus: not_inspected`, `completionResult: not_checked`, and `referenceTelemetry: unavailable`.
- No `repository.change.completed`, and no skill assessment, because the turn's end in the transcript is not known.

A reader shows the change as unobserved, never as unchanged.

Each record uses the settled event ID that the schema-12 worker uses, so the first writer wins and any later path adds nothing. A Stop whose prepared turn already has that record records nothing. Below writer schema 17, none of this is recorded: expired markers are only removed, and the next prepared prompt requests the settlement as before. The cached-base turn itself is recorded as [`terminal.turn.cached_base_observed`](../event-envelope-compatibility/payload-contracts/terminal-turn-cached-base-observed.md).

### Owner rules prepared for a turn (schema 15)

Schema 15 lets `terminal.context.prepared` say how many owner rules Lervo prepared for the turn. The payload gains one optional object, `appliedInstructions`, which copies three fields of the turn's instruction preparation report (`instructionPreparationReport`):

- `status`: `complete`, `incomplete`, or `unavailable`, as in the report.
- `preparedCount`: the owner rules whose full text the context carried, an integer from 0 to 256.
- `omittedCount`: the applicable or unresolved rules that did not fit the context's byte budget, an integer from 0 to 4,096, or null. All three fields are required. `omittedCount` is null exactly when the status is `unavailable`, as in the report, rather than absent, so an unknown count has one form.

The screen also enforces the report's own consistency: an `unavailable` status has `preparedCount: 0` and a null `omittedCount`, and a `complete` status has `omittedCount: 0`. The object holds no rule ID, path, or text, and any other key fails the payload. Today's report caps each count at 64; the wider bounds let that cap grow without another reader release.

These counts say what Lervo prepared, never that the provider received or followed a rule, because provider injection stays `unobserved` and use stays `unknown`. Readers must say "prepared", never "applied" or "delivered". Below schema 15, the envelope refuses `appliedInstructions`, because the payload schema itself ignores the envelope version. Readers shipped first. The prompt hook records the object, in a schema-15 envelope, once the repository's writer selects schema 15 or later. Below that, the hook leaves the object out and writes schema 1, as before. A context without an instruction report has no object. Counts the screen refuses leave the object out rather than lose the turn's record.

Since [ADR-0687 delivery](../../../knowledge/knowledge-store/delivery.md) a prompt carries only part of a turn's rules, so this object no longer counts a turn's rules; the knowledge store's `knowledge.delivery.recorded` and `knowledge.delivery.observed` events do ([ADE sessions](../../product-surfaces/ade-sessions.md)). Those events record a delivery the hook made and, separately, its observed reach.

### Query runs and the turn's own reads (schema 28)

[ADR-0852](../../../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) section 5 records every `lervo knowledge query` run, whatever it came to, as `knowledge.query.answered` in the project event store. Before it, a query that returned nothing, ran out of its budget, or failed was recorded nowhere. The payload has eight required fields:

- `providerSessionDigest`, `providerTurnDigest`, and `contextEventId`: the open turn the query resolved before retrieval, under the same binding as its `agent_query` selections. All three are null for a run outside a turn, which is recorded with actor `user`; a run inside a turn is recorded with actor `agent` and its provider.
- `purposeDigest`: the SHA-256 of the query sentence. The sentence itself is never stored.
- `outcome`: `answered` with one or more sources, `no_sources`, `context_budget_exceeded`, or `failed`.
- `failureCode`: the failure's own code for `failed`, lower-case and at most 96 characters, and null otherwise. A code that is not already in that form is lower-cased, its other characters become `_`, and `code_` is put first when it does not start with a letter, so distinct failures keep distinct codes.
- `sourceCount`: the number of returned sources, at least 1 for `answered` and 0 for every other outcome.
- `durationMs`: from accepted arguments to the outcome.

A run whose arguments were refused is a usage error and is not recorded. A run that cannot be recorded leaves the query's output and exit status unchanged and prints `Lervo could not record this query run (<code>).` to stderr, so the miss is not silent. A store whose writer selects a version below 28 records no run.

From the same schema, `terminal.turn.observed` gains an optional `loaded` object: which selected sources the turn read itself. The provider's adapter reads the turn's tool calls from the stretch of its transcript that the turn's skill and memory capture read, from its own prompt's start to the `Stop`'s end. It reads the whole stretch forward in chunks of at most 1 MiB of whole lines, at most the stretch's last 64 MiB, and passes over a line longer than 16 MiB. The adapter pairs each call with the result its transcript records; its reader keeps a call until the chunk that records the result, so chunks give the pairs a single read would. A call with no recorded result, or one a hook, the user, or a permission rule refused, read and wrote nothing. A call counts as a read only when the adapter declares that its result shows the text of the files it names (`textShown`), such as a Claude Code `Read` whose result is not marked as an error. A `Read` of a file too large to show returns an error and shows no text. A search that shows names, a count, or matching lines, such as `Grep` or `Glob`, only references its files. A shell command is never parsed for reads, so a file printed with `cat` is not one. A selected source whose path in the turn's checkout is among those reads is `loaded` with origin `agent_read`:

- `{ origin: "agent_read", status: "observed", documentIds, readCount }`: the path-derived IDs of the selected sources read, at most 256, and the number of distinct paths whose text the file tools showed. A turn that read nothing is observed with an empty list and 0.
- `{ origin: "agent_read", status: "unknown", reason }`: the reads could not be observed. `no_turn_reading` names a provider whose adapter reads no turn entries, `turn_start_unknown` a turn whose own prompt or start in the transcript is not proven, `transcript_unreadable` a stretch that could not be read, and `transcript_truncated` a stretch not read whole: longer than 64 MiB, so its earliest calls were not read, or with a line longer than 16 MiB that was passed over. Unknown is never 0.

Until 2026-12-20 the stretch was read as its last 1 MiB, so every longer turn was `transcript_truncated`; the host's events counted 1,332 of 5,832 observed turns that way (22.8%, pli_c15a3c63). The chunked read was measured before and after on the host's Claude Code transcripts modified from 2026-12-13 to 2026-12-20: 74 transcripts without subagents, 3,705 turns, 3.5 GB, the turns split at each prompt line the adapter names. Of those turns, 752 (20.3%) were longer than 1 MiB and read truncated; read in chunks, none is, the longest being 54.4 MiB. Every turn of at most 1 MiB gave the same steps both ways. Each longer turn's old steps were the last of its new ones, and the old read did not see 59,207 of the 86,514 steps in those turns, counted when `Grep` and `Glob` were still reads. Reading one turn and taking its steps, with the page cache warm, took p50 0.36 ms before and 0.31 ms after, p95 1.9 ms and 5.7 ms, p99 2.8 ms and 13.1 ms, and 1.4 ms and 49.9 ms for the longest turn. Each `Stop` that observes a turn is longer by that difference: p95 3.9 ms, at most 50 ms. The `Stop` as a whole was not timed again, and a cold page cache was not measured. Nothing read is kept after the read; while it reads the longest turn, the process grows by up to 70 MiB resident until garbage collection.

`loaded` holds no path, so the payload keeps excluding absolute paths. A source read only after the turn wrote it still counts here: when it was read is the governance check's question. `selected` and `referenced` keep their meaning, and `loadingStatus` on the prepared context keeps describing the hook's own loading. Schemas 1 through 27 reject `loaded` on `terminal.turn.observed` and reject `knowledge.query.answered`. A store at 28 writes every observed turn at 28 with `loaded`; below it, the turn is written as before.

#### Governance over selected canon

The same section amends the [ADR-0552](../../../../decisions/execution/grounding/0552-check-changes-against-the-canon-that-names-them.md) check at `Stop`, which counted every canonical source naming a changed path as consulted or missed whether or not the turn had selected it. Only a canonical source that the turn's queries or prepared context selected, and that names a path the turn changed, now governs that path. The check reads the same transcript stretch as `loaded`, in order, and Markdown changes are not checked:

- A governing source is `missed` when no file tool showed its text before the turn first wrote the path it names. A write counts only when the provider marked its result as no error. One marked an error wrote nothing, such as Claude's `Edit` refused because the file was not read first, and one whose result carries no mark, such as a Codex `apply_patch` called directly, is not proven, so neither is taken as the first write and no read is judged late against an edit that may not have happened. A shell command that Lervo holds as a possible write ([ADR-0860](../../../../decisions/knowledge/store/call-acts/0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md)) is no write here either: the paths it names are words of the command, such as `docs/a.md` in `git log -- docs/a.md`, not paths it is proven to have written, so it is only the unobserved step every shell command is. In the review of pull request #1905 on 2026-12-20, 200 Claude transcripts held 45 edits that ran and failed; none of them was followed by a read and a later edit of the same path, the order this misjudged before. A change that no file tool shows, such as one a shell command made, counts as the turn's last step, so a read anywhere in the turn comes before it. A source the turn changed itself is not missed. Any call that is not only a file tool, such as a shell command, may have read anything, so a source whose text no file tool showed before that write is unknown, not missed, when such a call came before the write. The turn's misses are the sources proven missed; when none is proven and some read is unknown, or the reads are unknown, so are the misses. They are never 0.
- A turn that changed a path some canonical source names, with no `knowledge.query.answered` naming its prepared context in its run, is `no_query` and is counted apart. When the store writes below 28, the turn's own prompt is not proven, or the run holds 1,000 recorded query runs after the context without one for this turn, the turn's queries are unknown.

The result stays in the private `turn-governance.json` (schema 3), never in an event. Each turn record keeps its counts of changed, named, governing, and missed paths and its query state, with `missedCount` the sources proven missed, or null when unknown. When one source is proven missed and another is unknown, `missedCount` counts only the proven one, so it is a lower bound. Agents read mostly through shell commands, whose reads are unobserved. In the adversarial review of pull request #1905 on 2026-12-19, 284 of 288 turns that edited a non-Markdown file ran a non-file call before their first edit, so a governing source those turns had would read as unknown. The sample was the last 80 Claude transcripts of this repository's workspaces. No verdict was run on those turns, and whether each had a governing source was not computed. Until reads are observed more widely, `no_query` is the signal this check gives most often, and an unknown is never counted as read or as missed. Records written by the ADR-0552 check have no named count and are not counted. The session's next prompt is shown one line: the missed sources for a `missed` turn, or a request to query for a `no_query` turn.

`terminal.turn.declared` retains an opaque declaration and context ID, exact repository revision, task mode, canonicalization and knowledge dispositions, deliberation disposition, optional completed-deliberation ID, and time.

These terminal events exclude prompts, retrieval-query text, bodies, final responses, transcripts, summaries, raw coordinates, configuration, secrets, and absolute paths. Agent declarations do not prove internal reasoning.

## Verification procedure

Focused regressions cover single, absent, and ambiguous open turns; expiry and exact marker removal; selected path boundaries and line suffixes; duplicate selections; citation compatibility; additive schema groups; and compact references with no loaded body. This task writes these tests without executing them.

Installed acceptance remains a separate check. In `axli`, use a Claude Code turn that runs `lervo knowledge query` and quotes one returned path in its final message. Inspect canonical events for one `context.selected` with `origin: agent_query`, the prepared context ID and matching digests, then one `terminal.reference.observed` with `referenceKind: path_mention` for that path and hash. Confirm the closing event and coverage show one selection and one path mention, and that the marker is removed. Retain repository revision, installed build, event IDs, and hashes as evidence. Query or reply text must not appear in the events. This implementation task does not execute installed acceptance.
