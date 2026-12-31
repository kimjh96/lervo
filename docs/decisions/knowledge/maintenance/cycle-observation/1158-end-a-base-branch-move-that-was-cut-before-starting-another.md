# ADR-1158: End a base branch move that was cut before starting another

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0610](../0610-write-lervo-effects-only-on-the-base-branch-as-commits.md) (the base branch follows its remote copy: what happens after Git was cut in a move)
Related: [ADR-0704](../../../operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), `pli_702c2c4d092453a01696ffdb`

## Context

Lervo keeps the checked-out base branch at its remote copy with `git reset --keep`. Git writes the files first, then the index, then the branch. When it is cut in between, the files of the new commit stand under the old one.

On 2026-12-30 at 11:09 KST this happened in `lervo`'s own checkout, most likely when an upgrade stopped the resident. Read only, the checkout held 19 of 19 deletions and 221 of 272 files, in path order. The 222nd file was missing, because Git removes a file before it writes the new one. Nothing after it was written.

The next cycle could still end that move while the remote stood still. But `main` changed some of the same files again. From then on those files held neither the old content nor the newest, so they looked like the owner's edits. Every cycle recorded `local_changes`, and the knowledge view stayed at the text of 09:00 for the rest of the day. The status blamed an uncommitted edit that nobody had made.

A stop is not the only way there. A power loss does the same, and so does the limit of 120 seconds for one Git command.

## Decision

1. **A move is written down before Git may write a file.** `.lervo/state/knowledge/local-base.json` gets `begunMove: {from, to, replayed, rewritten, at}`, where `at` is the time the move begins. An older version ignores the field and drops it at its next write.
2. **Only a move without an answer stays written down.** When the cycle returns, Git moved the branch or refused, and the field goes. A refusal wrote nothing, so a file that differs then is somebody's edit. Git ends with the same exit code when it refuses and when it fails half way, for example on a full disk. So Lervo reads the identity, size, and times of the move's files before and after. When none changed, Git refused. Otherwise the cycle fails, and the field stays.
3. **The next cycle ends the begun move first**, to its own target, and only then follows the remote. This applies while the branch still stands at `from`. Every file Git wrote then holds exactly the target's content, which ADR-0610 already lets pass. When the begun move cannot end, the branch is judged against the remote as before. The begun move is kept with its `obstacle`: `edited`, `target_missing`, or `file_too_large`.
4. **A missing file is no edit.** Git writes it again by itself, and has always done so in a plain move.
5. **A file that holds only the beginning of its new content is removed, so that Git writes it whole.** Git writes one file at a time, so this holds only when it is the single path of the move that has neither side's content, and when it was last written within the 120 seconds that Git may run after `at`. All its bytes are in the target commit.
6. **The index lock of the Git that was cut is removed.** A killed Git leaves `index.lock`, and every later Git command that writes the index fails. Lervo removes the lock only when it was last written within the 120 seconds that Git may run after `at`, and only 10 minutes after `at`. Until then the cycle waits and records no hold.
7. **Git that was stopped is not Git that refused.** Without an exit code the cycle fails and says so, instead of recording `local_changes`.
8. **The index is refreshed before a move.** `reset --keep` compares file times, not content. After a move over files with the same content, their index entries carry no times, so the next move was refused on a clean checkout until something else refreshed the index.

## Alternatives rejected

- **Ask Git by a dry run whether it would move.** `git read-tree --dry-run` allows a move that `reset --keep` then refuses, for example during a merge. A refusal must not depend on two commands that agree.
- **Let an upgrade wait for the move.** It covers one of the three causes. A power loss and the time limit would still leave the branch stuck.
- **Accept any content that the file had at some commit between the old tip and the remote.** It needs no record. But it cannot tell a file that Git had not finished, and a file that only the cut move changed would stay behind as an edit.
- **Write the new tree elsewhere and swap it in.** The checkout is the owner's folder, with ignored and untracked files in it.

## Privacy and failure meaning

The new field holds two commit IDs, a count, a flag, a time, and a fixed word for what stands in its way. A cycle in which Git was stopped reports its error. A cycle that waits for a lock reports nothing yet; the lock is at most 10 minutes old then.

## Limits

- **A checkout that was already stuck has no `begunMove`.** It is not freed by the update alone. On the owner's Mac there is one, and its target is known.
- **Someone who shortens a file within 120 seconds after a cut can lose that edit**, when it is the only file that differs and still holds a beginning of the new content. The same holds for an edit in the moment in which Git refuses.
- **A begun move whose target the remote dropped by a forced push** still ends at that target. The branch then holds commits the remote does not have, and stays at `other_commits`.
- **A file over 16 MiB that Git was cut in** is not removed, and the branch is held with `file_too_large`.
- **A lock on the branch instead of the index is not removed.** Git holds it for the last moment of a move.
- **Another program's lock can be taken for Git's own** when that program wrote it within 120 seconds after the move began and still needs it 10 minutes later.
- **After a power loss a file can hold bytes that were never written**, such as zeros. That looks like an edit, and the branch is held.
- **Someone who deletes a file that the move writes gets it back**, as with a plain move.

## Verification

- `packages/repository-knowledge-runtime/src/local-base-alignment.ts` orders the steps, `packages/repository-knowledge-runtime/src/local-base-cut-move.ts` clears what a cut left, and `packages/repository-knowledge-runtime/src/local-base-record.ts` keeps the record.
- `packages/repository-knowledge-runtime/test/local-base-cut-move.test.ts` cuts a real Git with a signal while it writes a chosen file, and lets the remote change the same files again before the next cycle. It also lets Git refuse, and fail by itself after it wrote files, and looks at whose bytes stay.
- `packages/repository-knowledge-runtime/test/local-base-same-content.test.ts` moves twice in a row, and past a file whose time alone changed.
