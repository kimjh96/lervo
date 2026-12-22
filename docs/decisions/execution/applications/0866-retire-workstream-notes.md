# ADR-0866: Retire workstream notes

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0462](0462-own-workstream-bookkeeping-and-stale-attention.md) (rolling notes, `droppedNoteCount`, and `appendNotes`)

## Context

ADR-0462 kept the newest 32 workstream notes, counted older ones in `droppedNoteCount`, and let `lervo workstream update` append notes with `appendNotes`. Work records now hold what an agent found, decided, and handed over, and documents hold what stays true. Notes duplicated both. Retention deleted every note past 32, and compact context replayed the kept notes on every prompt as "Current facts" or "Recorded facts (stale)", whether or not they were still true.

Before removal (pli_83eda117), an inventory found 535 notes in 55 of 105 workstreams. 412 cite a work record, pull request, commit, ADR, or artifact. Each of the 13 uncited notes in `lervo` was checked: every lasting fact was already in a document or a commit, and the rest were passing status. No note was moved. Snapshot artifacts were complete in the 8 event stores that opened; two stores did not open and are unknown.

Supervision also wrote a note that marked a prepared standing successor. A read of 12,031 snapshot artifacts in 10 stores found that marker in none of them.

## Decision

- **Notes are retired, not deleted from history.** The snapshot schema keeps `notes` and `droppedNoteCount` as optional fields with their old limits, so every earlier snapshot still validates. `notes` is no longer required.
- **A change may only carry the current value or drop it.** A draft, merge patch, or full snapshot that adds or changes either field is refused with the update blocker `notes_retired`. So is any `appendNotes`. A full snapshot that repeats the current notes unchanged is accepted. One decision, `changesRetiredFields`, serves both revision derivation and the update plan.
- **The next revision drops them.** Derivation removes both fields from the new snapshot and reports how many notes the previous revision held. The CLI prints that count and says the previous snapshot artifact keeps them.
- **`lervo workstream start` refuses `notes`** as an unsupported field and names this ADR.
- **Compact context shows no notes.** The "Current facts", "Recorded facts (stale)", and older-notes lines are gone. The supervision prompt omits both fields.
- **Replays of a recorded result keep what they replay.** A path that rebuilds an earlier snapshot exactly to check a recorded completion still carries that snapshot's notes. The next agent revision drops them.
- **A prepared standing successor is a field.** `standingSuccessor` holds `successorIndex` and `requestContentHash`. No reader of the old note marker is kept, because no stored snapshot has one.
- **A migrated `HANDOFF.md` adds no notes.** Its sections stay in the source artifact the snapshot links to.

## Consequences

- A fact an agent wants to keep goes on its work record or into a document, where it is reviewed and not cut at 32.
- A CLI from before this decision rejects a snapshot from after it, because `notes` was required and `standingSuccessor` is unknown. All hosts on the owner's Mac run one installed build, as ADR-0462 required for `droppedNoteCount`.

## Verification

- `packages/repository-knowledge/test/workstream-revision.test.ts` refuses `appendNotes`, new notes, and appended notes with `notes_retired`; accepts unchanged notes and `null`; and drops 30 notes and `droppedNoteCount` from an earlier snapshot in the next revision.
- `packages/repository-knowledge/test/workstream.test.ts` blocks an update plan that adds notes, and checks that a migrated `HANDOFF.md` keeps its sections in the source artifact only.
- `apps/cli/test/workstream-command-authoring.test.ts` refuses `appendNotes`, a notes patch, and a start draft with notes, and leaves the revision unchanged.
- `apps/node-runtime/test/supervision-standing.test.ts` recovers a prepared successor from `standingSuccessor` and refuses one prepared for a different request.
- `apps/node-runtime/test/supervision-reasoning-prompt.test.ts` keeps notes out of the supervision prompt.
