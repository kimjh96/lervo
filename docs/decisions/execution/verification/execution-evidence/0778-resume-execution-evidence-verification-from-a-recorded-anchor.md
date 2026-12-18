# ADR-0778: Resume execution evidence verification from a recorded anchor

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0437](../../../knowledge/repository/0437-stream-validated-recent-execution-evidence.md) (which execution events each collection validates), [ADR-0554](../0554-bound-what-a-reader-retains-never-history-length.md) (anchors are no longer only in memory)
Amended by: [ADR-0794](0794-carry-the-verified-execution-window-forward-with-its-anchor.md) (a resumed collection carries its window forward instead of reading it newest first)
Related: [ADR-0507](../0507-verify-event-history-at-the-point-of-use.md), [ADR-0776](../../../operations/trace/0776-read-attentions-knowledge-lifecycle-as-recorded-for-its-revision.md), `pli_76f2dada`

## Context

Two collectors build the execution-event evidence of the knowledge scan: the four pages of the full lifecycle compilation and the recent window of 4,096 events for interactive queries. Each call walks the event log from the first event with `visitEventSnapshot`. The store decodes and hash-checks every row, and the collector validates the privacy of every execution event, also the ones outside its window.

The cost grows with the log and no call can skip it. On 2026-12-08 the `~/Lervo/lervo` store held 241,612 events. On this Mac under load, the page collector took 3.4 s and the recent window 4.2 s. About 15 commands pay it, among them `lervo knowledge query`, the first `lervo application attention` of a revision, `lervo terminal status`, terminal declarations, migration, intake, and bootstrap. ADR-0776 kept attention from paying it twice within one revision and left the walk itself to a separate decision. This is that decision.

The log is append-only. The store assigns each sequence inside a serialized write transaction, and triggers reject updates and deletes (ADR-0507). Each event hash covers the hash of its predecessor. A prefix that was verified once therefore stays verified while the same event still stands at its end. ADR-0554 already uses this for long-running processes: an in-memory cursor verifies what was appended after its anchor, and a periodic full audit re-proves the chain below it. A command runs once and exits, so it has no memory to keep the anchor in.

## Decision

The execution evidence collectors record a verified anchor in private state and resume from it.

### The anchor

`.lervo/state/knowledge/execution-evidence-anchor.json` holds one anchor for the checkout whose store the collector reads:

- `schemaVersion` (1), `adapter` (the execution-event source adapter, `execution-event-v1+event-chain`), and `projectId`;
- `seq`, `eventId`, and `eventHash` of the head the collection verified through;
- `auditedAt`, when a collection last walked the whole log.

It holds no event content. Losing it costs one full walk. A collection replaces it whole, through a temporary file and a rename. A failed write throws as itself, so a full walk never repeats unseen (pli_53a2e60e).

### When a collection may resume

A collection resumes only when all of these hold:

- the store still returns the anchor's event by its ID, at the anchor's sequence, with its hash and project;
- the head is not behind the anchor;
- the adapter and the project match;
- `auditedAt` is less than 24 hours old and not in the future;
- the store offers `get` and `listNewestFirst`.

Otherwise the collection walks the whole log as before, and its `auditedAt` becomes the current time.

### What a resumed collection verifies

1. `visitEventSnapshot` starts after the anchor, with the new `from` option. Each link from the anchor to the observed head is checked, so the head extends the anchor. Each execution event in that range is validated as before: schema and hash by the store, privacy and the 256 KiB bound by the collector, and the project.
2. The window is read newest first through the store's type index, `listNewestFirst`, in pages of 1,000. Each returned event is hash-checked by the store and validated again by the collector. Reading stops at the first event that does not fit the count or byte bound. This is the same window the forward walk keeps: that window is the longest suffix within both bounds, and an event too large for the byte bound ends the suffix in both.
3. The collection records the head as the next anchor and keeps `auditedAt` of the walk that verified the prefix.

A resumed collection costs time linear in the events appended since the anchor plus the window, not in the whole log. The full walk returns at least once a day.

### What changes in the guarantee

Before this decision, every collection validated every execution event in the log (ADR-0437). Now each execution event is validated when a collection first reads it, again whenever it is in the window, and again at least once a day by the full walk. Between audits, the prefix below the anchor relies on the store's append-only triggers and on the chain: the anchor's event still has the hash it had when the prefix was verified.

A rewrite that changes an event's bytes below the anchor without changing the anchor's hash, such as a direct database edit that skips the triggers, is found by the next full walk, by any read of that row, or by `verifyIntegrity()`. A privacy policy change that does not change the adapter identifier applies to events below the anchor at the next full walk. Events in the window and events appended since the anchor are checked against it at once.

The legacy `collectExecutionEventSources` adapter and callers that pass no anchor root keep walking the whole log.

## Events, states, privacy, and failure meaning

- No event or schema changes. The anchor file is private, rebuildable state under `.lervo/state/knowledge/`.
- A broken link after the anchor, unsafe evidence after the anchor or in the window, a newest-first page out of order, an event of another project, or a repeated event ID fails the collection with `knowledge_evidence_source_invalid`, as a full walk does. The anchor is not advanced.
- An anchor that is missing, holds bytes that are not an anchor, is expired, is from another project or adapter, or is no longer in the store is not a failure. It only costs a full walk.
- An anchor file that exists but cannot be read, such as for a permission, and an anchor write that fails, fail the collection as themselves; the caller classifies them as operational failures (ADR-0649).

## Alternatives

- **Key the lifecycle cache on an appended digest of the execution events.** Each append would extend a running digest, and the cache would compare it instead of collecting sources. The window's members depend on the policy limits in force when it is read, and events that leave a sliding window would have to be removed from the digest. A cache miss still needs the window's content. Rejected: it adds a second writer to every append and still needs this read.
- **Raise or remove the walk for every reader.** Rejected: ADR-0437 and ADR-0554 keep validation in force for evidence a scan may cite. This decision bounds how often the old part is re-read, not whether it is checked.

## Verification

- `packages/repository-knowledge/test/verified-execution-window.test.ts`: a resumed collection reads only the 40 events appended since the anchor forward and returns the same window as a full walk, with count, byte, and no binding bound, and with an event too large for the window. An anchor that is a day old, names another hash, sequence, project, or adapter, is audited in the future, or is unreadable, and a store without `listNewestFirst`, each start the walk from the first event. Unsafe evidence appended after the anchor and outside the window fails, and so does a broken link after the anchor. The page collector returns the same pages with and without an anchor. Removing the validation of appended events, or never using the anchor, makes these tests fail. An anchor file without permissions, and an anchor write whose temporary path is a directory, throw from the collection, and the next collection carries the window again; ignoring either failure makes the test fail.
- `packages/storage-contract/test/event-reader.test.ts`: `visitEventSnapshot` with `from` visits only the later events, refuses a head that does not extend the anchor, and refuses an anchor beyond the head.
- On this Mac, against the 241,612-event `~/Lervo/lervo` store with the anchor in a temporary directory: the page collector took 3,363 ms without an anchor and 974 ms resumed (46,633 sources, identical pages). The recent window took 4,222 ms without and 165 ms resumed (4,096 sources, identical). The load average was about 21.
- After release, the first `lervo knowledge query` and `lervo application attention --json` of a day in `~/Lervo/lervo` still pay a full walk, and later calls do not.
