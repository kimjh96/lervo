# ADR-1167: Keep a context's delivery marks until it is emptied

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0989](0989-empty-the-delivered-set-before-a-start-reads-anything-else.md) (what a hook writes back at its end), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#once-per-session)
Amended by: [ADR-1217](../../../operations/storage/file-events/1217-keep-a-sessions-delivery-state-and-send-backs-in-one-database-each.md) (the second read and the write are one transaction)
Related: [ADR-0941](0941-keep-what-each-subagent-received-apart-from-its-session.md), [ADR-1074](../agent-memory/1074-bring-a-lesson-on-its-own-files-and-a-folders-lesson-again-only-at-a-write.md), `pli_f4dc6049833c50d00f71606b`

## Context

A rule or lesson given to a context is marked in the session's state and not given to that context again. From 2026-12-29T20:00Z to 2026-12-30T20:00Z, 144 lessons still came again in the same words while the context held them (`lervo` 43, `axli` 101). The delivery records and the transcripts give each one a cause:

| Cause                                                                          | `lervo` | `axli` | Estimated tokens |
| ------------------------------------------------------------------------------ | ------- | ------ | ---------------- |
| The state kept 256 marks and dropped the oldest                                | 0       | 65     | 9,201            |
| The hook of a call made at once wrote back the state it had read, without them | 23      | 24     | 7,742            |
| Two hooks chose the lesson before either had marked it                         | 17      | 12     | 5,222            |
| A session start and the first call ran at once                                 | 3       | 0      | 469              |

The observer had confirmed every one of the first two groups in the transcript, so it took no mark away.

**The bound was below what a context holds.** 40 of 407 `axli` contexts took more than 256 different rules and lessons, at most 332. Rules share the bound. In `axli`, 833 whole rules went again after at least 200 later marks, about 812,000 characters. 48 of the day's 417 denied calls carried such a rule, and in 47 of them no other rule stood in the reason, so the agent had to repeat a call for rules its context already held. No `lervo` context reached the bound: the most was 224.

**A tool hook replaced the whole state.** A prompt already added only its own changes. A tool call wrote back everything it had read at its beginning, which undid the marks, the written files, and the told documents of every hook that ended in between.

## Decision

1. **A context keeps 1,024 marks** (`packages/repository-knowledge/src/knowledge-delivery-selection.ts`), three times the most seen. The bound stays only for a state that never empties. The state's file may hold 512 KB (`apps/cli/src/terminal-knowledge-session.ts`), since a larger one reads as empty. All lists at their bounds fit in it, with the rules held until the last two emptyings beside them (`heldBefore`, ADR-0908): such a state is about 412 KB. At the first bound, 256 KB, a state with 600 marks and those two sets took 277 KB and read as empty. Only `memoryShown` has no bound of its own.
2. **A hook writes only what it changed** (`mergeTerminalKnowledgeSession`). It reads the state again and joins its changes to what the state holds by then (`apps/cli/src/terminal-delivery-changes.ts`):
   - It adds its marks, denied scopes, written files, told documents, and the acts the session took. What it only kept, and another hook removed meanwhile, stays removed.
   - What is still to look for, `unprovenWrites` and `committedElsewhere`, names the call that set it last (`lastCall`). A hook that settled it ends it only when no other call set it since that hook read the state, because its look did not cover that call. Where no other hook changed it, what this hook made of it stands, so the time moves on with each look. What two hooks set stands from the earlier time, with the directories of both. `heldBefore` stays as long as `unprovenWrites` does.
   - Of every other field, the value of the hook that ends later stands.

   The pre-tool hook, a prompt, and the check of a Git hook or claim use it.

3. **An adjustment still replaces the whole state, once,** as soon as the state is read (ADR-0989). An emptied set must hold nothing the model lost.
4. **An answer that fails after its marks were written takes back only its own.** When two hooks gave the same text and one of them fails, the mark goes although the other gave it, so the text comes once more. When the context was emptied between the mark and the failure, the value a mark had before can come back. When two calls marked `unprovenWrites` and the hook that started first wrote last, its failure also ends the other's mark; a commit still looks at those files.

## Limits

- Two hooks that choose before either has marked still both give the text: 29 of the 144, about 0.3 tokens a call. Holding one hook until the other ends would need a lock that a stopped hook could leave behind, and dropping a text on another hook's mark could withhold one whose answer never arrives.
- No lock is held, so a hook can still lose marks written between its second read and its write. That is a few milliseconds instead of the hook's whole run.
- A hook that read the state before a compaction and ends after it adds its own marks to the emptied state. It no longer puts the old set back.
- A look settles what it read, also a command whose hook has answered and that is still running. What it writes after that is looked at only when a commit takes it. In 12 pairs of a commit's hook and a command's hook started at once, all 12 lost the command with the code before. With this code two runs of 12 kept 8 and 7; in the other pairs of the first run the commit's hook read the state after the command's hook had written it. Of 216 calls with several commands, one a commit, whose hook times are known, 2 overlapped. Knowing whether a command ended would take one more read of the transcript in every such hook.
- An older build reads a state above its own bound, 64 KB or 256 KB, as empty and gives everything again. This can happen only while both builds run.

## Alternatives not taken

- **No bound.** Codex declares no compaction, and a state that is never emptied would grow for the life of its session.
- **Keep rules and lessons under separate bounds of 256.** One context held 210 lessons beside its rules, so a longer one would meet the same fault.
- **Forget a mark once its text is far back in the context.** The text is still in the context. Whether an old rule is followed less was not measured here.

## Cost

One hook's reads and writes of its state, 400 rounds, three runs in turns with the old code, load 28 to 35:

| State             | Median, ms  | p95, ms      |
| ----------------- | ----------- | ------------ |
| Before, 256 marks | 7.0 to 8.0  | 31.9 to 42.3 |
| After, 256 marks  | 8.4 to 9.2  | 34.3 to 50.3 |
| After, 600 marks  | 9.8 to 11.4 | 43.3 to 70.3 |

A hook that changes nothing reads the state once, as before.

## Verification

- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a rule does not come again after 512 later marks; a state that never empties still drops its oldest.
- `apps/cli/test/terminal-knowledge-session-write.test.ts`: a state whose lists are all full reads back whole.
- `apps/cli/test/delivery-marks-of-calls-at-once.test.ts`: a hook that ends while another runs keeps its marks, and a command that may write is still looked for whichever of its hook and a commit's ends first.
- `apps/cli/test/terminal-delivery-changes.test.ts`: what each joined field holds after two hooks, in both orders of their ends.
- `apps/cli/test/terminal-kept-session.test.ts`: what two hooks add stands side by side, a compaction's emptying stays, and a failed answer takes back only its own marks.
- Not measured yet: an installed day. The count is made again the same way, over one whole UTC day after the release is installed, with the denominators above. Expected: 0 repeats from the bound, and few from a state written back.
