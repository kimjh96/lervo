# ADR-0913: Note the checkouts a turn reaches as its calls run

Status: `accepted`  
Date: 2026-12-23  
Amends: [ADR-0862](0862-find-changed-code-no-canon-names-and-have-its-author-name-it.md) (which checkouts a turn is judged over)  
Related: [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the freshness check at the turn end), [ADR-0633](../providers/hooks/0633-record-a-linked-worktree-in-its-registered-repository.md) (one evidence root for a repository's worktrees), [ADR-0860](../../knowledge/store/call-acts/0860-hold-a-shell-statement-lervo-does-not-model-as-a-possible-write-for-the-rules-for-editing.md) (possible writes), pli_4e22049d1e0d87bee7ccddd2

## Context

A turn's changes were told for the checkout that held its prepared snapshot and for the one it ended in. A turn that began in one checkout, edited another, and ended where it began has both in the same place. Its Stop, its declaration, its canon governance, and its freshness check all read that checkout, found nothing, and gave no reason. The changes in the other checkout were neither counted nor reported as unknown.

Nothing left at the turn's end tells which other checkouts to look at. Looking at every worktree of the repository would cost a Git read for each and would blame a turn for what other agents do in theirs, since several work side by side.

## Decision

### The pre-tool hook notes each checkout a call reaches

The knowledge hook that runs before each tool call already reads what the call does. When it lets a call run, it notes every checkout of this repository that the call may change, with the time. It notes before the call runs, so whatever the call changes comes after the note.

- A file tool's write reaches the checkout its path is in, and the note names the path.
- A call that is to commit is noted as such for the checkout it runs in, so a session that committed there is told from one that only passed ([ADR-1156](../../knowledge/store/delivery-evidence/1156-judge-a-commit-where-the-turn-made-it-and-count-the-ones-no-check-looked-at.md)).
- A shell statement that may write reaches the checkout it runs in and the ones its words name. It names no written path, because its words do not bound what it wrote.
- A plain read reaches nothing.
- A checkout of another repository is left out. It keeps its own evidence.

The rule reads the shape of the call that the adapters already give. It holds no list of commands or directory names of its own.

### The turn's end reads the noted checkouts

Stop, the declaration, and the settlement of a turn without a Stop add the noted checkouts to the ones they already judge. Each is read from the time the turn first reached it, by the rule for a checkout without a snapshot: the reflog tells where HEAD was, and a file's change time tells whether it was touched since.

- **Unchanged since then:** the checkout is not named. The turn only passed through.
- **Every changed path was named by the turn's file tools:** the change is the turn's. It is counted and its documents are checked.
- **Anything else changed:** the reason is `turn_authorship_unknown`. Another session may work in that checkout, and Git does not say which of them wrote a path. A shell command's change is in this case too.
- **The notes exist and cannot be read, or one line of them is not a note:** the reason is `store_unavailable`. It is never read as no checkout.

A prompt can rename a session's notes while they are read. The running turn's file is read first and the ended one after it, so notes renamed meanwhile are found under the second name ([ADR-1156](../../knowledge/store/delivery-evidence/1156-judge-a-commit-where-the-turn-made-it-and-count-the-ones-no-check-looked-at.md)).

A settled turn is judged after the next one started, so a noted checkout that changed gets `next_turn_started`, as the checkout a turn moved to already does.

## State, privacy, and failure meaning

- Notes live in `.lervo/state/terminal-integration/turn-reached/`, one file for each session, named by the provider session digest and readable only by the owner's account. A line holds the time, the checkout's absolute path, and at most one repository-relative path. It never holds a command or file content. No event is added.
- The next prompt sets the file aside as `.ended.jsonl` before it is answered, so the settlement of the ended turn can still read it. A file untouched for 24 hours is deleted by a later prompt.
- A file stops naming written paths at 1 MiB. Checkouts are still noted, so a change past it is of unknown authorship and never none.
- A settlement request gains the optional `reached`: the noted checkouts with their times, or null when the notes could not be read. Earlier readers ignore it.
- `turn_authorship_unknown` joins the reasons of `untold` in the governance record and of `unchecked.json`. The turn is not blocked for it.
- A damaged line stays in its file, so the turn after it is `store_unavailable` too, until a later turn's notes replace the file. A new note starts its own line after one that was cut short.
- A note that cannot be written never changes the call's answer.

## Consequences

- The note costs little. On a clone of this repository with 9,940 files, 100 calls each at a load average between 11 and 16 took p95 0.5 ms for a read, 12.0 ms for the first write to a checkout, and 2.2 ms for a repeated one, with one outlier of 150.5 ms. With a full 1 MiB file the p95 was 12.5 ms.
- A turn that reached no other checkout adds p95 4.2 ms to each of the two readings at its Stop. Over 30 runs, one noted checkout took p50 184 ms and p95 302 ms unchanged, and p50 446 ms and p95 615 ms changed. The checkouts are read side by side within the existing 2.5-second bounds. The whole Stop was not timed.
- A turn that runs a command Lervo does not model in a worktree where another session is writing gets `turn_authorship_unknown`, though it may have written nothing. This is the safe side, but it adds records of unknown changes. Their number is to be counted after the install.

## Limits

- A change with no tool call, by a tool the knowledge hook does not run for, or after a note that could not be written, leaves no trace here.
- A directory only the shell knows, as in `cd "$X"`, is not noted.
- A checkout removed before the turn ends reads as `turn_change_unavailable`.
- A turn whose prepared snapshot no checkout holds stays `store_unavailable` as a whole.

## Rejected alternatives

- **Read every worktree at Stop.** Its cost grows with the number of worktrees, and it cannot tell this turn's work from another agent's.
- **Count every change in a noted checkout as the turn's.** It would ask an agent to name or confirm files another session wrote.
- **Prepare a snapshot when a call first reaches a checkout.** It hashes the whole checkout inside a tool call, whose hook may add at most 200 ms.

## Verification

- `apps/cli/test/terminal-turn-reached-checkouts.test.ts` covers what is noted, another repository left out, a full file, the next prompt, a damaged line, a line without its end, and notes that cannot be read. `apps/cli/test/terminal-turn-reached-renames.test.ts` covers notes renamed while they are read.
- `apps/cli/test/terminal-moved-turn.test.ts` covers whole turns through the real hooks that edit another checkout and come back, one that only reads there, one whose change is of unknown authorship, one without a Stop, and unreadable notes.
- `apps/cli/test/terminal-freshness-turn-end.test.ts` covers the freshness check in a reached checkout and its unchecked record.
- `packages/adapter-contract/test/shell-statement-calls.test.ts` covers the directory a shell statement runs in.
