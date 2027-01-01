# ADR-1207: Write a file only when something changed, and keep a busy one open

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0831](../../../knowledge/maintenance/preparation/0831-store-query-preparation-caches-as-keyed-shards.md) (the shards of one write are written, marked, and swept several at a time)
Related: [ADR-0602](../../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (the records of the wake channel), [ADR-1212](1212-keep-a-served-hooks-knowledge-stores-open.md) (the next step), `pli_b20d09b78aff2f80394c534b`, `pli_c5218330`

## Context

macOS tells every file watch of changes through one service, `fseventsd`. After enough rounds of changes that service frees no memory until the Mac restarts. Lervo's own share has to stay under 3.2 rounds a second for a Mac to run 30 days on it: 8,388,607 rounds in 2,592,000 seconds.

Three one-minute samples of the installed 0.111.12 on 2027-01-01, at load 25 to 35, held 7.34 rounds a second that named a file of Lervo. Three things stood out.

- **Writes that change nothing.** Setting the mode a file has already still changes its status time, and the service reports it. Rounds that held only such a change were 1.24 a second. Files were also replaced by the same content, or by content where only the time of the observation differed.
- **Content stored again.** Of 56 puts into the content stores of two repositories, 46 repeated content the store held. Each wrote, synced, linked, and removed a temporary file to learn that.
- **Files opened for one write.** The service reports a written file when its writer closes it. Twenty writes through one open file made 2 rounds, and twenty that opened it each time made 20. A SQLite transaction that deletes its journal reports the journal twice.

## Decision

1. **A file changes only when what it says changes.** A mode is set only when it differs. A record whose readers never ask when it was observed holds no time of observation. Content that stands already is not written again.
2. **The content store looks before it writes.** `put` of `packages/cas/src/cas.ts` verifies an object that is there as it verified one it found while publishing: a damaged object, or a prefix that is no real directory, still fails the put.
3. **The host's admission database keeps its journal file** (`journal_mode = PERSIST`). The journal is as safe as one that is deleted. An earlier release that deletes its own works beside it.
4. **A subscriber of the wake channel holds its record open** for as long as it lives, and changes it by one write of the same length (`packages/event-store-sqlite/src/change-channel-held-record.ts`). The file is still replaced whole when it is missing, is another file, or has no room. A record that cannot be written is no longer passed over in silence: the process warns with `event_channel_record_unwritten` and the cause, once until a record is written again.
5. **Files of one store that must change together change together**, at most 16 at a time (`packages/repository-knowledge/src/files-together.ts`), so that one round carries several. The manifest is still written only after all its shards.

## Alternatives

- **WAL for the admission database.** Each call opens and closes it, and the last connection to close removes the log and its index. It made the most rounds of the four modes: 42 and 30 for 20 commits, against 33 and 23 with the journal deleted and 21 and 22 with it kept.
- **Leave out the sync of a replaced file, or the mode of its temporary file.** Neither showed a clear difference.
- **One connection to the admission database for the life of a process.** It would save more, but a statement that waits there for another process's lock blocks the event loop, and each caller now chooses how long it waits.
- **A watchdog that restarts `fseventsd`, or Lervo's state on a volume of its own.** The owner's Mac is not changed for Lervo's writes.

## Consequences

The same scene was run with the code before and after, side by side, twice, at load 30. Each did its work 20 times, 0.2 seconds apart.

| Writer                                                | Rounds before | Rounds after |
| ----------------------------------------------------- | ------------- | ------------ |
| Put content the store holds                           | 47, 53        | 7, 5         |
| Open the admission database                           | 23, 25        | 1, 1         |
| Admit a call and end it                               | 50, 63        | 42, 40       |
| Record the provider a call runs on                    | 28, 39        | 6, 1         |
| Record the head a subscriber saw                      | 27, 29        | 5, 7         |
| Store 30 moved keys of 3,000 cache entries, six times | 239, 148      | 103, 100     |

- A put of content the store holds no longer syncs. A put of new content reads one more directory entry.
- A call still makes about two rounds of the admission database: its admission and its end are two commits that other processes must see.
- A subscriber's record is padded with spaces to a multiple of 1,024 bytes. Every reader parses it as before.
- **Not reached by this decision alone.** Replaying the samples without these writes left more than 3.2 rounds a second. What remains is the event stores and their pings, opened for each hook, and the state of deliveries and of what is sent back, which changes with each call.
- **Unknown:** the rounds of an installed day. `pli_c5218330` counts them.

## Verification

- `packages/cas/test/pending-puts.test.ts` and `packages/cas/test/owner-only-mode.test.ts`: nothing is written for held content, a damaged object and a linked prefix still fail, a removed object is stored again, and wrong modes are mended.
- `packages/repository-knowledge-runtime/test/admission-database-mode.test.ts`, `provider-cli-selection.test.ts`, and `checkout-base-branch.test.ts` in `packages/repository-knowledge-runtime`: an open leaves the file as it is, one journal serves beside an earlier release, and unchanged records stay the same file.
- `packages/event-store-sqlite/test/change-channel-held-record.test.ts`: a record is whole to a reader while it is written, and after its writer is killed.
- `files-together.test.ts` in `packages/repository-knowledge` and `coordination-home-memo.test.ts` in `packages/project-storage`.
- 15 faults were planted one at a time, such as writing held content again or dropping the padding. The tests caught all 15.
