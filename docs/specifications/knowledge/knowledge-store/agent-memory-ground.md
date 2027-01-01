# Agent memory ground

Status: `accepted`
As of: 2026-12-29

This page details how the knowledge resident judges an agent's memory entry again when what it rests on moved ([ADR-1071](../../../decisions/knowledge/store/agent-memory/1071-judge-a-lesson-again-when-its-ground-changes.md)), and marks the words of it that are no longer so ([ADR-1087](../../../decisions/knowledge/store/agent-memory/1087-say-which-words-of-a-lesson-are-out-of-date.md)). The entries themselves are in [agent memory entries](agent-memory-entries.md).

## What is followed

- **Which entries.** Those whose text reached a session (`reached.json`), and that are neither dormant, held against canon, nor a commitment.
- **Names.** The words of the text that name code: at least five characters, with an inner capital, an underscore, a dot, or a hyphen (`packages/repository-knowledge/src/agent-memory-ground.ts`).
- **Files.** The entry's `scope.files` where it has them, else its `scope.paths` ([ADR-1074](../../../decisions/knowledge/store/agent-memory/1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md)). A folder or a glob has no lines, so an entry on folders alone is asked about only for its work.
- **Lines.** In each of those files, the lines that carry such a name and two on each side, trimmed.
- **Work.** The records the entry names in its evidence or text, whole or by at least eight digits of the ID, and whether each is done or cancelled. Each name is looked up once in a pass, by its key in the kept ledger (`packages/repository-knowledge-runtime/src/work-ledger-fold-reads.ts`), so the cost follows the names and not how many records there are. A start of an ID that two records share names neither.
- **The branch.** The one work lands on, as `baseRef` in `packages/repository-knowledge-runtime/src/agent-memory-git.ts` reads it. A repository without one is not judged (`no_base`).

An entry seen first is compared with the lines that branch held when its words were written (`writtenAt`, else `recordedAt`), so a hold or a rest in between hides no change. One recorded with other words or files is seen first again, and so is one whose files the resident just filled in.

## When a question is due

- Lines that carried a name differ, or are gone: due, but not within seven days after an answer.
- Work the entry names ended: due at once.
- Lines that first appear, and changes elsewhere in a file: not due.
- A call that failed: due again after 10 minutes, doubling up to a day.

## The question and its answer

`agent_memory_ground_check` is a governed no-capability call with the purpose `agent_memory_ground`. It carries one entry, at most five of its work records, and at most six of its files, those with a line that came or went first: whether each exists, the last eight commits to it since the entry was written, and at most 7,000 characters of its lines. Each line is marked by how it stands to the moment the entry was written: `+` came since, `-` stood there then and is gone from the file, and no mark stood there then and still does. A file none of whose shown lines came or went carries no lines at all, and neither does any file of an entry older than the branch. For an entry with marks, the lines come even when none came or went. `packages/repository-knowledge-runtime/src/agent-memory-ground-material.ts` gathers it, and `packages/repository-knowledge/src/agent-memory-ground-contract.ts` holds the words and reads the answer.

| Answer    | Meaning                                                                                                | Effect                                       |
| --------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `changed` | Something the entry states or tells the agent to do is no longer so, and no part of it is still of use | A second question, then rest                 |
| `over`    | It only reports work that ended, with nothing to use elsewhere                                         | A second question, then rest                 |
| `partly`  | Some of its words are no longer so, and another part is still of use                                   | A second question, then the words are marked |
| `keep`    | It is still worth giving                                                                               | Settled until its ground moves               |
| `unsure`  | The material does not settle it                                                                        | Settled until its ground moves               |

The answer first names, in `usefulPart`, what an agent could still use in other work. Then it copies into `outdatedPart` the words of the entry that the material shows to be no longer so, at most 200 characters. A limit, a name, a place, a step, or a behavior that is another one now counts, and so does a fault the entry tells as found and the material shows fixed. What was done, measured, or decided at that time stays so. An `over` that names a useful part is read as `keep`. A `changed` that names one is read as `partly`.

`changed`, `partly`, and `over` count only with evidence the material holds: an ended work record, or at least 12 characters quoted from a path's commits since the entry or from lines that touch one marked `+` or `-`. An unmarked line is older than the entry, so it is no evidence against it: a lesson is mostly written before its own change lands. A `partly` also counts only when its words stand in the entry. Without evidence the answer is `unproven` and the entry is kept.

The second question is a call of its own. What is done is what both answers found (`packages/repository-knowledge/src/agent-memory-ground-doubt.ts`):

| The two answers, in either order             | Effect                                             |
| -------------------------------------------- | -------------------------------------------------- |
| `changed` or `over`, and `changed` or `over` | The entry rests                                    |
| `partly` and `partly`, one holds the other   | The fewer words are marked, and the entry is given |
| `partly` and `changed`                       | The words are marked, and the entry is given       |
| Anything else                                | The entry is given as it was                       |

Marking adds to `outdatedParts` of the version that was judged, beside the marks already there. A mark is no new ground, so nothing is asked until a line or a work record moves.

An entry with marks is asked about with each mark's number, words, and what showed it. Its answer also gives `soNow`, the numbers of the marks that are wrong now: the change was taken back, or the words only tell of that time. A number raises a doubt as an outdated part does, and the mark comes off when the second answer gives it too. Words that a mark covers, or that cover one, raise no doubt. That the material no longer holds what showed a mark says nothing about it. An answer that names a mark that is not there is a failed call.

Every version Lervo writes to mark an entry goes through `packages/repository-knowledge/src/agent-memory-rewrite.ts`, which keeps `writtenAt`; `apps/cli/src/agent-memory-promote-command.ts` retires an entry the same way. `apps/cli/src/agent-memory-read-command.ts` shows the mark in a listing. The check against owner rules leaves the mark and that time out of what it asks about (`packages/repository-knowledge-runtime/src/agent-memory-canon-state.ts`).

Resting writes a `dormant` version with the reason `outdated`, the verdict, and `shown` (the path or record, and the quote), only onto the version that was judged. The notice is `agent_memory_dormant`. Its agent undoes it by recording the subject again.

## State and log line

`.lervo/state/knowledge/agent-memory/ground.json` (at most 16 MiB) keeps, for each followed entry, digests of its words, lines, and work, what moved, the first answer that raised a doubt, the time of the last answer, and a failed call's next time. Of a file it keeps only the words that answer quoted, until the second answer. It is written after every answer. A record that does not read starts anew, which asks again and loses no entry.

A pass that called, found no gap, or was put off writes one line `{ at, pid, cliVersion, repositoryRoot, memoryGround, conditions }`. `memoryGround` holds `calls`, `kept`, `rested`, `marked`, `unmarked`, `unsure`, and `unproven` (the last four are those of `kept`), `failed`, `noGap`, `due` (entries still due when the pass ended), `ended` (`no_base`, `none_due`, `time_spent`, `deferred`, or `stopped`), and `deferral`. The line carries no path, no work record, and no text. A pass that throws is kept as the step `ground` with the other steps' failures. A Git read that gave no answer is told by its code and by why ([ADR-1194](../../../decisions/foundation/1194-give-a-process-the-time-lervo-was-too-busy-to-read-it.md)): `agent_memory_ground_base_unread`, `agent_memory_ground_tree_unread`, `agent_memory_ground_log_unread`, or `git_objects_unread` (`packages/repository-knowledge-runtime/src/git-read-error.ts`).

`packages/repository-knowledge-runtime/src/agent-memory-ground.ts` runs a pass, `packages/repository-knowledge-runtime/src/agent-memory-ground-track.ts` notices what moved, and `packages/repository-knowledge-runtime/src/resident-memory-ground.ts` says when a pass runs: after a cycle ends, and again while entries are due. The pass runs in the process that judges beside the cycles, `lervo knowledge worker --judgments` ([ADR-1147](../../../decisions/knowledge/maintenance/cycle-observation/1147-judge-beside-the-cycles-in-a-process-of-its-own.md)).
