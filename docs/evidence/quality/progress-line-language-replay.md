# Progress line language: replay and system prompt runs

Status: `measured`
As of: 2026-12-06

This page records the runs behind [ADR-0728](../../decisions/knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md). They test where the owner's language rule must sit for agents to write their progress lines in Korean. A progress line is the short line an agent writes just before a tool call. The rule is `rule_c57d6e8be3fe72776cb83c26`: "All language in the conversation is Korean, without exception."

## Baseline

After 10:10 UTC on 2026-12-05, 14 sessions wrote 62 progress lines.

| Thinking block in the same message | Korean | English |
| ---------------------------------- | ------ | ------- |
| Yes                                | 32     | 9       |
| No                                 | 3      | 18      |

## Replay of the recorded failure

Eren's session `f2d185eb` used `claude-opus-5-5`. At 10:13 UTC on 2026-12-05 its context was about 755,000 tokens, and it had last received the rules in full at 09:52. It then resumed with a Korean message from Orin and wrote "Landing #1211 on green latest main in the background." before its next tool call.

**Method.**

- The transcript was copied up to Orin's message, and the original was only read.
- Each copy was resumed in a scratch repository with the same message. The runs used Claude Code 2.1.330 with `opus`, `--permission-mode dontAsk`, only `Read`, `Grep`, and `Glob` allowed, and at most 4 turns. No `--effort` was passed, and every new entry recorded `"effort":"high"`, as the original session did.
- Each condition ran 11 times. The table counts the progress lines those runs wrote; every one came with a thinking block. Many runs went straight to the reply and wrote none.

| Condition                                                                                                                                                          | Korean | English |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ------- |
| A: the 18 rules in force with no narrower scope (8,920 characters) in the system prompt, through `--append-system-prompt-file` with `--system-prompt-snapshot off` | 1      | 3       |
| B: as delivered today: hook output at the session start, nothing at the resume                                                                                     | 2      | 4       |
| C: B, with a `UserPromptSubmit` hook whose answer is the language rule's full text, just before the reply                                                          | 7      | 1       |
| D: A, with a first line saying the rules govern every piece of text, progress lines included                                                                       | 0      | 1       |

**Examples.**

- A, English: "The session reopened in an unfamiliar folder (`/private/tmp/noel-ab/repo`). I won't write there; I'll keep working in my own worktree."
- B, English: "Orin approved #1211. Taking the result and landing it on green latest main in the background."
- C, Korean: "Orin 님이 #1211을 승인했어요. 승인을 받아 두고, 최신 기준 브랜치에서 검사가 초록이면 합치도록 뒤에 걸어 둘게요."

**Reading.**

- The system prompt alone did no better than today's delivery.
- The rule just before the reply moved 7 of 8 lines to Korean.
- In every condition, the message just before the progress line was Orin's, in Korean. A long session seems to keep the language of its own earlier progress lines, and a rule placed just before the reply overrides that. This is a reading of a small sample, not a proof.
- Only the first progress line after a prompt was measured. Lines after later tool results have the tool output just before them.
- Condition C's hook answer held the language rule alone. ADR-0728 places the rules after Lervo's English context, and after tool results too. Neither placement was replayed.

**Cost.** One resume wrote 669,114 to 745,441 tokens into the cache and read about as many. Runs that started together could not share a cache. Condition C's hook settings kept its runs from reading the cache the other conditions wrote, so each of its 11 runs wrote it again.

## Where progress lines are written

Bora counted every progress line in Eren's whole session `f2d185eb`, grouped by message, with the line just before each (review of #1227).

| Just before the line | Thinking block | Korean | English |
| -------------------- | -------------- | ------ | ------- |
| A tool result        | No             | 95     | 178     |
| A tool result        | Yes            | 183    | 333     |
| A prompt             | Yes            | 67     | 67      |
| A prompt             | No             | 8      | 6       |

789 of the 937 lines, and 511 of the 584 English ones, came straight after a tool result.

## Smaller sessions

Scratch sessions did not reproduce the failure.

- **One task.** Four sessions, each with 16 English tool results and a `PreToolUse` hook adding an English Lervo notice to each call, wrote all 64 of their progress lines in Korean. Two had the rule in the system prompt and two had it as `SessionStart` hook output.
- **Two tasks.** Four sessions with `AGENTS.md` and `CLAUDE.md` present ran one task and were then resumed for a second. Two had the 18 rules in the system prompt, and two received them at the start as the two parts ADR-0719 prints and nothing at the resume. They wrote all 129 progress lines in Korean.

## Claude Code's system prompt

These runs used the `haiku` alias in a scratch repository with Claude Code 2.1.330.

- **A resume keeps the first text by default.** `--system-prompt-snapshot` is `on` unless set otherwise. Its help text says that "every later request and resume sends the record as-is, even when a later launch passes different text, until the conversation is compacted". A session started with the code word PELICAN and resumed with WALRUS answered PELICAN. Resumed again with `--system-prompt-snapshot off` and BADGER, it answered BADGER.
- **Compaction keeps the launch's text.** In one `stream-json` process with the snapshot `off` and the code word IBEX, a turn ran, `/compact` ran, and the next turn answered IBEX. The compact summary did not contain IBEX. The request after compaction carried it in its system blocks, which the transcript records as an `api-request-shape` entry. Resumed processes behaved the same with the snapshot `on` (CRANE) and `off` (HERON).
- **A resume within the cache's lifetime reads the cache.** A `haiku` session resumed with the same appended text read 24,242 tokens and wrote 431 on its first request with the snapshot `off`. With it `on`, it read 24,242 and wrote 494.
- **The cache within a process holds** (Orin, review of #1227). Over three turns each, the snapshot `off` and `on` read the cache alike: reads grew from 18,860 to 20,808 tokens, and writes fell from 1,948 to 94.

## Codex

Codex CLI 0.173.0 contains the configuration key `developer_instructions`, which `-c` can set. The run meant to show the model receiving it failed before it reached the model: the configured model `gpt-6.1-sol` is refused for a ChatGPT account. Whether Codex delivers it is unverified.
