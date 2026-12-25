# ADR-0933: Keep no copy of a refresh that Lervo can rebuild

Status: `accepted`  
Date: 2026-12-24  
Amends: [ADR-0916](0916-store-a-backup-copy-as-its-difference-from-what-the-effect-wrote.md) (which effects keep a backup after they end)  
Related: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (undo of an effect), [ADR-0708](../../knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (command-run effects), pli_a5875e9f1a2b83d6d72a37a1

## Context

`lervo migrate knowledge` rewrites generated files, and each run kept a sealed backup for 30 days. The reason for 30 days is that a notice may have named the undo. For this command no notice did: the command received the backup ID and dropped it. The refresh that writes only generated instruction bridges did the same.

On 2026-12-24 the repositories on the owner's Mac held these backups:

| Repository | Backups | From this command | Stored   |
| ---------- | ------- | ----------------- | -------- |
| lervo      | 76      | 72                | 20.56 MB |
| digimon    | 36      | 35                | 6.05 MB  |
| flemo      | 23      | 22                | 1.62 MB  |
| others     | 21      | not counted       | 0.30 MB  |

In digimon, 34 of them recorded the same change, from one inventory to the same other one. In the lervo backups that were compared, each refresh changed 4 to 125 paths, all under `.lervo/state/knowledge/current/` or `docs/knowledge/`. Git ignores both folders there, and Lervo builds both from repository sources.

## Decision

The backup of a generated effect lives only while the effect runs when all of these hold:

- Every changed path is under a folder that Lervo rebuilds. `rebuildableKnowledgeRoots` in `packages/repository-knowledge-runtime/src/managed-knowledge-scope.ts` is the one list of them.
- The plan knows the bytes of every file it replaces or deletes as Lervo's own (`replacesLervoBytes`): a recorded generation, or state that only Lervo writes. A file it creates replaces nothing.
- Git ignores every changed path.
- The effect moves no document.

A missing `replacesLervoBytes` means unknown, so the backup stays. An example is a generated page that a person edited: the refresh writes the page again, and the backup is the only copy of the edit. The command names its undo. When Git cannot say what it ignores, the backup stays as well.

- **While it runs.** The backup is taken as before. An effect that fails part-way is put back from it.
- **After it succeeds.** Lervo renames the backup folder to `<backup-id>.released` and then deletes it. Each command-run effect, whether its own backup stays or not, also deletes the released folders that a stop or a failed deletion left behind. When the rename fails, the backup stays whole and follows the usual 30 days.
- **What the command says.** It reports how many generated files it rebuilt and that no copy is kept. It names no undo. When a released folder cannot be deleted, the command does not say that no copy is kept. It says how many backups are still on disk and the error code, and its JSON names each one in `undeletedBackups`. The next effect tries again.
- **Every other generated effect.** It keeps its backup, and the command now names the undo in its text and its JSON (`notice.undo`). This covers the generated instruction bridges and a repository that tracks its generated pages.

Backups that exist already stay until their 30 days end.

## Alternatives

- **Keep the backup and name its undo.** The next refresh writes the same files again, so the undo has no lasting effect.
- **A shorter window for all backups.** It breaks undos that a notice promised.
- **Take no backup for such a refresh.** A refresh that fails part-way would leave files of two generations.
- **Delete the existing backups now.** They end within 30 days without another deletion rule.

- **Look only at the folder and at Git.** The generated pages are ignored in a default repository too, so an edit to one would be lost without a copy.

## Consequences

- A refresh of ignored generated files adds nothing to the backup folder after it ends.
- An announced undo that also covers a generated file is refused with `restore_conflict` once a refresh has rewritten that file. This was so before. What is new is that the refresh leaves no backup to step back through first.
- The background upkeep and `lervo migrate knowledge` build the same files from different sources: only the command adds execution events. They can therefore rewrite each other's result. This decision removes the copies, not that difference, which has its own work record.

## Verification

- `apps/cli/test/generated-effect.test.ts` covers an ignored refresh, a refresh that fails, an ignored path outside the rebuildable folders, a file the plan does not know as Lervo's own, a tracked generated page, a Git failure, earlier backups, a leftover released folder, and a released folder that cannot be deleted.
- `apps/cli/test/generated-effect-hand-edit.test.ts` runs the command on a page that a person edited: it keeps one backup, names the undo, and the undo brings the edit back.
- `packages/repository-knowledge/test/structural-publication-regeneration.test.ts` covers which operations carry `replacesLervoBytes`.
