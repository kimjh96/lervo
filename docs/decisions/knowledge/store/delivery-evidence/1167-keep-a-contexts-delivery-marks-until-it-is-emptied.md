# ADR-1167: Keep a context's delivery marks until it is emptied

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0989](0989-empty-the-delivered-set-before-a-start-reads-anything-else.md) (what a hook writes back at its end), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#once-per-session)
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

1. **A context keeps 1,024 marks** (`packages/repository-knowledge/src/knowledge-delivery-selection.ts`), three times the most seen. The bound stays only for a state that never empties. The state's file may hold 256 KB (`apps/cli/src/terminal-knowledge-session.ts`), since a larger one reads as empty, and all lists at their bounds fit in it.
2. **A hook writes only what it changed** (`mergeTerminalKnowledgeSession`). It reads the state again and adds its marks, denied scopes, written files, and told documents to what the state holds by then. What it only kept, and another hook removed meanwhile, stays removed. The pre-tool hook, a prompt, and the check of a Git hook or claim use it.
3. **An adjustment still replaces the whole state, once,** as soon as the state is read (ADR-0989). An emptied set must hold nothing the model lost.
4. **An answer that fails after its marks were written takes back only its own.**

## Limits

- Two hooks that choose before either has marked still both give the text: 29 of the 144, about 0.3 tokens a call. Holding one hook until the other ends would need a lock that a stopped hook could leave behind, and dropping a text on another hook's mark could withhold one whose answer never arrives.
- No lock is held, so a hook can still lose marks written between its second read and its write. That is a few milliseconds instead of the hook's whole run.
- A hook that read the state before a compaction and ends after it adds its own marks to the emptied state. It no longer puts the old set back.
- An older build reads a state above 64 KB as empty and gives everything again. This can happen only while both builds run.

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

- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a rule does not come again after 600 later marks; a state that never empties still drops its oldest.
- `apps/cli/test/terminal-knowledge-session-write.test.ts`: a state whose lists are all full reads back whole.
- `apps/cli/test/delivery-marks-of-calls-at-once.test.ts`: a hook that ends while another runs keeps its marks.
- `apps/cli/test/terminal-kept-session.test.ts`: what two hooks add stands side by side, a compaction's emptying stays, and a failed answer takes back only its own marks.
- Not measured yet: an installed day. The count is made again the same way, over one whole UTC day after the release is installed, with the denominators above. Expected: 0 repeats from the bound, and few from a state written back.
