# ADR-1143: Read only what is new in the resident's skill and capture steps

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0597](../0597-keep-idle-and-non-owner-residents-off-the-repository.md) (what the skill usage cursor holds, and from where its reads start)
Amends: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (owner-turn capture keeps readings too)
Related: [ADR-1129](../admission/1129-begin-a-turn-with-the-step-that-has-waited-longest.md), [ADR-0982](../admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md), [ADR-0554](../../../execution/verification/0554-bound-what-a-reader-retains-never-history-length.md)
Work record: `pli_f75334fc`

## Context

A resident turn ends after 20 minutes while another repository waits (ADR-0982). In the first turn of this repository on 0.111.6, on 2026-12-30 from 12:22:43Z to 12:42:09Z, owner-turn capture took 633 s and the terminal skill step 505 s. The document check, which waited behind them, did not run.

Both were mostly waiting. They used 53 and 24 s of CPU time, at a load average of 29 to 45, in the background band of macOS. What they waited for was mostly work whose result was already known:

- **The instruction catalog, 498 s.** Capture scanned the whole repository, about 12,000 files, to name `AGENTS.md` and the files of `docs/instructions`.
- **The skill usage, 205 s.** Each refresh read every skill event of 30 days again: 22,200 events, of which 9 name a skill.
- **The skill catalogs, 132 s.** Each of 97 turns listed the skill tree of the commit it ended at and read each skill, although many turns ended at one commit and most commits hold the same skills.

## Decision

Each of the three reads what is new and keeps the rest.

- **The catalog comes from kept readings.** `scanInstructionsKeepingFiles` in `packages/repository-knowledge/src/configured-scan-kept-files.ts` scans with the caches of ADR-1107 and reads only the texts a catalog names. The entries, their hashes, and the snapshot ID are those of a full scan. A caller that has a scan of its own still passes it.
- **The usage is counted by the hour.** `packages/repository-knowledge-runtime/src/terminal-skill-usage-tally.ts` holds how many events fell in each hour. A refresh, in `packages/repository-knowledge-runtime/src/terminal-skill-usage-state.ts`, adds the events recorded since the last one and drops the hours that left the window. The window therefore begins at the start of an hour, so it holds up to one hour more than 30 days.
- **A cycle reads each commit once.** `installedTerminalSkillCatalogs` in `packages/repository-knowledge-runtime/src/terminal-installed-skills.ts` keeps a catalog for each commit and the bytes of each skill for the length of the cycle.

Which turns are captured, which skills are observed, and what counts toward retirement do not change.

## State and failure meaning

`.lervo/state/knowledge/terminal-skills/usage-cursor.json` becomes schema 2: a digest of the inputs, the last event counted, and the counts by the hour with at most 20 event IDs each. Unlike schema 1 it names skill IDs and paths, as `usage.json` beside it does. It stays private (0600) and holds no turn content.

- A cursor that is missing, damaged, of another version, or names an event this log does not have costs one full read. An older CLI reads schema 2 as no cursor, and reads everything once.
- A cache of file readings that could not be stored leaves the record of [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), and the next scan reads those files again.
- A skill tree that Git could not read stays `unknown` for that turn. It is not kept, so the next turn at the same commit asks Git again.
- When the skills of the checkout's own commit cannot be read, the queued turns are still assessed, and the step then ends as failed, with its error in the record of failing steps. Before, the usage was left as it was and nothing said so.

## Measurements

Copies of this repository with 12,200 files and of its event log, in a job of the background band like the resident's, at a load average of 21 to 43. The build before this change and this one ran in turns, four rounds, after a one-line edit of one TypeScript file. CPU time leaves out Git's own.

| Part                       | Before, wall    | After, wall   | Before, CPU    | After, CPU     |
| -------------------------- | --------------- | ------------- | -------------- | -------------- |
| Instruction catalog        | 52.6 to 367.3 s | 3.6 to 23.4 s | 18.9 to 25.6 s | 2.6 to 3.2 s   |
| Skill usage                | 1.4 to 58.8 s   | 0.03 to 0.4 s | 1.2 to 3.1 s   | 0.02 to 0.03 s |
| Skill catalogs of 96 turns | 7.3 to 21.9 s   | 1.7 to 7.0 s  | 0.43 to 0.49 s | 0.08 to 0.15 s |

The first run after the change has nothing kept yet and is not in the first two rows. It took 206.5 s and 26.3 s of CPU time for the catalog, and 1.5 s and 1.2 s for the usage. The later usage runs had no new event to read.

The snapshot IDs, the number of catalog entries, and the skills found were equal in every round. The usage counted 11 more observed turns, those between the start of the hour and the exact start of the 30 days.

The two steps in an installed release are not measured yet. The 100 s that the skill step spent on practice observations are not part of this change.

## Alternatives

- **Give the two steps a longer turn.** Every other repository would wait longer for the same work.
- **Raise the resident's priority.** ADR-1126 rejects it: the owner's own work comes first.
- **Read the instruction files without a scan.** A capture records the snapshot ID of the repository it judged by, and only a scan gives it.

## Verification

- `packages/repository-knowledge/test/configured-scan-kept-files.test.ts`: a catalog from kept readings is that of a full scan after an edit of code and of an instruction, and no other unchanged file is read.
- `packages/repository-knowledge-runtime/test/terminal-skill-usage-state.test.ts`: unchanged inputs read nothing, a new event is read alone, and over 90 days of a moving window every refresh equals a projection from all events. A turn kept on this host is not counted twice, and a damaged, older, or foreign cursor reads everything once.
- `packages/repository-knowledge-runtime/test/terminal-installed-skill-catalogs.test.ts`: twelve queued turns at three commits read each commit that exists once for the turns, a commit that does not exist stays `unknown`, a failed read is asked again, and a failure to read the checkout's own skills fails the step after the turns are assessed.
