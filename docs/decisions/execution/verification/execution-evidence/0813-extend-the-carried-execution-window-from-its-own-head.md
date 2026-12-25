# ADR-0813: Extend the carried execution window from its own head

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0794](0794-carry-the-verified-execution-window-forward-with-its-anchor.md) (the window no longer has to run through the anchor)
Amended by: [ADR-0834](0834-read-only-the-carried-window-members-a-reader-can-use.md) (a reader reads only the members within its own bounds)
Related: [ADR-0778](0778-resume-execution-evidence-verification-from-a-recorded-anchor.md), `pli_76f2dada`

## Context

ADR-0794 carries a collection's verified window only when the window's header names exactly the anchor's `seq`, event ID, and hash. The anchor and the window are written one after the other, and only the anchor is required:

- a collection whose window write hits a lock, or loses the race to another collection, still writes the anchor;
- a build without the window, such as the installed v0.97.2, writes only the anchor.

After either, the header runs through an earlier or a later event than the anchor, and the next collection reads the whole window newest first again. In `~/Lervo/lervo` on 2026-12-09 the header ran through `seq` 269,412 while the installed hooks had moved the anchor to 269,665. A `lervo terminal status` built from main at 586f1294d spent 1,798 ms collecting the window, 1,238 ms of it reading 51,724 members newest first.

The header and the anchor never needed to match. Each event's hash covers its predecessor's, so an event the store still holds under the hash the header names fixes the whole prefix before it, as the anchor's event does.

## Decision

A resumed collection carries the window when its header runs through an event the store still holds, at or before the observed head. The header need not name the anchor.

### When a collection carries the window

ADR-0794's conditions hold, except the first, which becomes:

- the header names the source adapter and the head's project;
- its `seq` is between 1 and the head's `seq`, and the store's event under the header's event ID has that `seq`, the header's hash, and the head's project.

ADR-0778 still decides whether a collection resumes at all: without a usable anchor it walks everything, which also renews the daily audit.

### What a carrying collection does

`visitEventSnapshot` starts after the header's event instead of the anchor's. It proves the head extends that event and validates each execution event appended since. When the header is behind the anchor, the collection validates the events between them again. When the header is ahead of the anchor, it skips the events the window's collection already validated. The rest of ADR-0794 is unchanged.

The collection writes the window only when the head moved past the header. It applies the change only while the header still names the event it read the window through. The anchor still records the head with the audit time it had.

## Events, states, privacy, and failure meaning

- No event, schema, or file layout changes.
- A header whose event the store does not hold under its hash, from another project, or ahead of the head is not a failure. The collection reads the window newest first and records it, as ADR-0794 specifies.
- Unsafe evidence or a broken link after the header's event fails the collection with `knowledge_evidence_source_invalid`. The anchor and the window are not advanced.

## Alternatives

- **Write the anchor and the window in one transaction.** Rejected: they are separate files, the anchor is required and the window optional, and it would not cover a build that writes only the anchor.
- **Move the anchor into the window database.** Rejected for now: it changes ADR-0778's file, and the event-chain proof makes the agreement unnecessary.

## Verification

- `packages/repository-knowledge/test/verified-execution-window.test.ts`: a collection carries a window of 50 events through `seq` 300; the anchor is then rewritten alone to `seq` 306 or 294, and 6 events are appended. The next collection reads nothing newest first, reads forward only from 300, returns the full walk's window without a repeated event, and records the anchor at 318 with the original audit time. The collection after it reads forward only from 318. Both cases failed before the change: each read the window newest first. The existing cases still pass, including a changed header hash, which the store does not hold under that hash.
- On this Mac in `~/Lervo/lervo`, with the header at `seq` 269,412 and the anchor at 269,665, `lervo terminal status --json` under `--cpu-prof` spent 1,798 ms in `collectVerifiedExecutionWindow` with the main build at 586f1294d, 1,238 ms of it newest first. With this change it spent 220 ms, 203 ms of it reading the carried window, and read nothing newest first. Both first runs took over 30 s for reasons outside this path: a cold knowledge scan of 4.5 to 5.8 s and over 13 s idle. The second run with this change took 1.06 s.
