# Agent memory ground

Status: `accepted`
As of: 2026-12-29

This page details how the knowledge resident judges an agent's memory entry again when what it rests on moved ([ADR-1071](../../../decisions/knowledge/store/agent-memory/1071-judge-a-lesson-again-when-its-ground-changes.md)). The entries themselves are in [agent memory entries](agent-memory-entries.md).

## What is followed

- **Which entries.** Those whose text reached a session (`reached.json`), and that are neither dormant, held against canon, nor a commitment.
- **Names.** The words of the text that name code: at least five characters, with an inner capital, an underscore, a dot, or a hyphen (`packages/repository-knowledge/src/agent-memory-ground.ts`).
- **Lines.** In each file of the entry's scope, the lines that carry such a name and two on each side, trimmed. A folder or a glob in the scope has no lines.
- **Work.** The records the entry names in its evidence or text, whole or by at least eight digits of the ID, and whether each is done or cancelled.
- **The branch.** The one work lands on, as `baseRef` in `packages/repository-knowledge-runtime/src/agent-memory-git.ts` reads it. A repository without one is not judged (`no_base`).

An entry seen first is compared with the lines that branch held when the entry was written. One recorded with other words or paths is seen first again.

## When a question is due

- Lines that carried a name differ, or are gone: due, but not within seven days after an answer.
- Work the entry names ended: due at once.
- Lines that first appear, and changes elsewhere in a file: not due.
- A call that failed: due again after 10 minutes, doubling up to a day.

## The question and its answer

`agent_memory_ground_check` is a governed no-capability call with the purpose `agent_memory_ground`. It carries one entry, at most five of its work records, and at most six of its files: whether each exists, the last eight commits to it since the entry was written, and at most 7,000 characters of its lines. Each line is marked by how it stands to the moment the entry was written: `+` came since, `-` stood there then and is gone from the file, and no mark stood there then and still does. A file none of whose shown lines came or went carries no lines at all, and neither does any file of an entry older than the branch. `packages/repository-knowledge-runtime/src/agent-memory-ground-material.ts` gathers it, and `packages/repository-knowledge/src/agent-memory-ground-contract.ts` holds the words and reads the answer.

| Answer    | Meaning                                                                                                | Effect                         |
| --------- | ------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `changed` | Something the entry states or tells the agent to do is no longer so, and no part of it is still of use | A second question, then rest   |
| `over`    | It only reports work that ended, with nothing to use elsewhere                                         | A second question, then rest   |
| `keep`    | It is still worth giving                                                                               | Settled until its ground moves |
| `unsure`  | The material does not settle it                                                                        | Settled until its ground moves |

The answer first names, in `usefulPart`, what an agent could still use in other work. A `changed` or `over` that names such a part is read as `keep`.

`changed` and `over` count only with evidence the material holds: an ended work record, or at least 12 characters quoted from a path's commits since the entry or from lines that touch one marked `+` or `-`. An unmarked line is older than the entry, so it is no evidence against it: a lesson is mostly written before its own change lands. Without evidence the answer is `unproven` and the entry is kept. The second question is a call of its own, and must again give `changed` or `over`.

Resting writes a `dormant` version with the reason `outdated`, the verdict, and `shown` (the path or record, and the quote), only onto the version that was judged. The notice is `agent_memory_dormant`. Its agent undoes it by recording the subject again.

## State and log line

`.lervo/state/knowledge/agent-memory/ground.json` (at most 16 MiB) keeps, for each followed entry, digests of its words, lines, and work, what moved, a doubt, the time of the last answer, and a failed call's next time. It keeps no line of a file. It is written after every answer. A record that does not read starts anew, which asks again and loses no entry.

A pass that called, found no gap, or was put off writes one line `{ at, pid, cliVersion, repositoryRoot, memoryGround, conditions }`. `memoryGround` holds `calls`, `kept`, `rested`, `unsure` and `unproven` (those of `kept`), `failed`, `noGap`, `due` (entries still due when the pass ended), `ended` (`no_base`, `none_due`, `time_spent`, `deferred`, or `stopped`), and `deferral`. The line carries no path, no work record, and no text. A pass that throws is kept as the step `ground` with the other steps' failures.

`packages/repository-knowledge-runtime/src/agent-memory-ground.ts` runs a pass, `packages/repository-knowledge-runtime/src/agent-memory-ground-track.ts` notices what moved, and `packages/repository-knowledge-runtime/src/resident-memory-ground.ts` says when a pass runs: after a cycle ends, and again while entries are due.
