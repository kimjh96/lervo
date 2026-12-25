# ADR-0728: Carry the owner rules for every reply in the session system prompt

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (hosted sessions, and the prompt answer)
Amended by: [ADR-0738](turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0822](0822-end-tool-answers-with-the-every-reply-rules-by-title.md), [ADR-0919](delivery-evidence/0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md) (the room guide in the block), [ADR-0941](delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (not for subagents)
Related: [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (which rules are for every reply), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), [Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md), [progress line language replay](../../../evidence/quality/progress-line-language-replay.md)

## Context

The owner's language rule is `rule_c57d6e8be3fe72776cb83c26`: "All language in the conversation is Korean, without exception." Agents still wrote English progress lines, the short lines written just before a tool call. After 10:10 UTC on 2026-12-05, 14 sessions wrote 62 of them. Of the 41 written in a message with a thinking block, 32 were Korean. Of the 21 written without one, 18 were English. This baseline is 35 Korean lines out of 62.

pli_8054b728 explained it this way: progress lines follow English tool output, and the rule reaches a session once, as hook output, at its start or when the rules change. Two more facts bear on that explanation.

- **Almost every rule applies to every action.** On 2026-12-06, 18 of the 23 rules in force had no narrower scope, 8,870 characters in all. [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) narrows them, and places the few that govern every reply in `every_reply`.
- **Placement near the reply decides; the system prompt alone does not.** This was tested by replaying the moment the failure was recorded (below).

### What the runs showed

The runs are recorded in [the progress line language replay](../../../evidence/quality/progress-line-language-replay.md).

- **The recorded failure, replayed.** Eren's session `f2d185eb` (`claude-opus-5-5`, about 755,000 tokens of context) wrote "Landing #1211 on green latest main in the background." after a Korean message from Orin. Copies of it were resumed with the same message under four conditions, 11 runs each.
  - With the 18 rules in the system prompt, 1 of 4 progress lines was Korean.
  - With today's delivery, 2 of 6 were Korean.
  - With the language rule's text just before the reply, in the prompt hook's answer, 7 of 8 were Korean.
  - The system prompt alone did no better than today's delivery. A long session seems to keep the language of its own earlier progress lines, and only a rule placed just before the reply overrode that. The sample is small.
- **Short sessions did not fail.** Eight scratch sessions wrote all of their 193 progress lines in Korean, whether the rules were in the system prompt or in hook output.
- **Claude Code 2.1.330 keeps the first system prompt on a resume.** `--system-prompt-snapshot` is `on` by default, and a resume then sends the first launch's text "even when a later launch passes different text, until the conversation is compacted". With the snapshot `off`, a resume carries the new text.
- **Compaction keeps the launch's text.** After `/compact`, the next request still carried it in its system blocks.
- **The cache holds within one process** with the snapshot `off`.
- **Codex is unverified.** Codex CLI 0.173.0 reads a `developer_instructions` key, but the run meant to show it reaching the model failed on the configured model.

### The product owner's direction (Yuna, quoted)

- "정말 모든 행동에 해당하는 소수의 소유자 규칙(언어, 말투, 프로세스를 멈추지 않기)은 provider 어댑터를 통해 에이전트 세션의 시스템 프롬프트로 넘겨 주세요. 세션을 다시 열 때마다 새로 넣어 주세요." (Pass the few owner rules that truly apply to every action, such as language, tone, and not stopping work, to the session's system prompt through the provider adapter, and put them in again each time the session reopens.)
- "나머지 규칙: 범위를 다시 나눠서, 해당하는 행동을 할 때만 전달되게 해 주세요." (Rescope the other rules so they arrive only at the actions they cover.)
- "늘어나는 경우: 상한으로 자르지 말고, 일정 크기를 넘으면 알리기만 해 주세요." (When the set grows, do not cut it at a cap; only give notice above a set size.)

The replay shows that the system prompt keeps these rules in every request, through compaction and reopening, but does not by itself change the language of progress lines. This decision therefore keeps the system prompt, as directed, and adds the one placement the replay shows working.

## Decision

A rule placed in `every_reply` is one that derivation and its independent check judged to govern every reply ([ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md)). A rule with no narrower scope is either placed there or still unplaced.

### The session block

The session block is built from two parts:

- **Owner rules.** Each owner rule in force with no narrower scope, in full. This is the set of ADR-0719, read through the same loader, so it is never part of a set.
- **Owner instructions.** The agent's instructions from the owner, and its defaults, as the room block prints them today. "Tone" in the direction above is a persona or habit instruction, not an owner rule.

The first line names only the rule-set digest and the instructions' digest. The knowledge version is left out, because it changes within minutes without any rule changing, and a changed system prompt makes the provider write the whole conversation into its cache again. When the set cannot be read or built, the block says so and names `lervo knowledge rules`. It never carries part of a set.

### Hosted launches carry it in the system prompt

- **Contract.** The adapter contract gains `HostedLaunchIntent.systemPrompt`: the block's text and the path of a private file for it. Only an adapter that declares `systemPromptFile` takes it. The launch returns `systemPromptFile` (path and content), which the session host writes before the process starts, as it writes the settings file.
- **Claude.** The Claude adapter passes `--append-system-prompt-file <path> --system-prompt-snapshot off` in both conversation modes, for a new session and for a resume.
- **Probe.** The adapter declares `systemPromptFile` only for a Claude Code whose `--help` lists `--system-prompt-snapshot`, checked once per executable and version. An older one launches without the block, and the `session_block_unsupported` attention item names its version (`observed`, non-blocking, `actionOwner: user`, `requiresUserAction: true`: upgrade Claude Code). Its sessions keep ADR-0719's delivery.
- **Every launch.** A start, a reopen, and a room participant's launch each build the block again from the set and the agent's current instructions.
- **Codex.** Codex keeps `systemPromptFile: false` until a real Codex session shows that `developer_instructions` reaches the model. This follow-up is a step of pli_e717ff27, held by Noel.

### Every-reply rules end each prompt and tool answer

- **Where progress lines are written.** In Eren's whole session `f2d185eb`, 789 of 937 progress lines came straight after a tool result, and so did 511 of its 584 English ones (Bora, review of #1227). Only the first line of a turn follows the prompt.
- **What.** Two answers end with the full text of each rule placed in `every_reply`, after all other Lervo context:
  - the prompt hook's answer;
  - the pre-tool hook's answer to a tool call. Claude Code shows that answer's added context with the tool's result, so the rules sit just before the next progress line.
- **Size.** On 2026-12-06 the rules would be the language rule alone, 157 characters a prompt or tool call.
- **Which tools.** Lervo's pre-tool handler runs only for `Read|Grep|Glob|Bash|Edit|Write|MultiEdit|NotebookEdit`, and its answer ends with the rules. A second Lervo `PreToolUse` group covers `Agent|Task|WebFetch|WebSearch|Skill|ToolSearch|TodoWrite|mcp__.*` and prints only the rules, with no delivery selection or claim. Project settings and a hosted launch's settings both get it, merged as the part handlers of ADR-0719 are. A tool in neither list gets no ending, and the scan counts lines after it apart.
- **When.** Every prompt and every covered tool call in every session: hosted or started in a terminal, Claude or Codex, and whether or not the session block reached it.
- **Unchanged when the hook fails.** An answer whose hook failed or was not served carries no owner rule, as ADR-0719 says, and says so.
- **What the replay tested.** Condition C's prompt answer held the language rule alone. The decision puts the rules after Lervo's English context instead, and after tool results too. The replay tested neither. The scan after release is that test, run on the shipped placement (Verification).

### Hooks in a session whose launch carried the block

- **Evidence.** The launch passes a launch ID in the environment, as it passes the agent ID. It leaves evidence keyed by provider session ID and launch ID in the private file `.lervo/state/terminal-integration/session-prompt/<session>.<launch>.json`. The file holds each rule with the content hash written, and the instructions' digest.
- **When evidence counts.** A hook uses the evidence only when its own environment names the same launch ID. A session someone reopens in a terminal with `claude --resume` has no launch ID and no block, so its hooks deliver as ADR-0719 says.
- **Session start and compaction.** The part handlers of ADR-0719 print no rule that the evidence holds at its current hash. The room text leaves out the instructions that the evidence holds at their current digest.
- **Tool calls and prompts.** These count those rules as delivered and record them in `knowledge.delivery.recorded` as `loaded` at the launch. Lervo claims `injected` only once a transcript reader shows the text in a request's system blocks, which this decision does not add.
- **Another launch of the session.** A relaunch that keeps the conversation replaces the system prompt. The session's state names the launch whose rules it counts. When a hook's environment names another launch, or none, the rules only the earlier launch carried stop counting as delivered. Each goes again where it applies, unless the new launch carries it at the same hash. The `launch` record that notes this lists them in `omittedRules` as `not_applicable`. A rule a hook answer gave in the same context stays delivered. Until 2026-12-25 the earlier launch's rules kept counting ([Repeated launches](#repeated-launches)).
- **A rule narrowed since the launch** counts while it is in force at the hash the launch wrote, because its text is still in the system prompt. Scope decides when a rule is sent, not whether the context holds it.
- **A rule that changes during a session** is delivered in full at its new hash, as now.
- **A rule retired or superseded during a session.** The next hook answer says, once, that the rule in the session's system prompt no longer applies, and names its successor if it has one. Each later answer up to the next launch repeats it in one line, `No longer applies: <rule-id>`.

### Repeated launches

On 2026-12-25 Noel read the transcripts of the sessions that edited files in `lervo` and `axli` (pli_89df186a3d57079d00ddd489). Between them, 157 relaunches kept the conversation and changed the rules in the system prompt. In 224 cases a rule still in force with the same text left the prompt, in 27 sessions. Every such rule had been narrowed since the earlier launch. In 32 cases a hook had also given the rule in the same context. No read, edit, commit, or push that such a rule covers followed in the same context, so no harm was found. Four limits apply. 29 transcripts were gone. Files written by a shell command were not counted. Neither were assignments, reviews, claims, merges, or pull requests. Only 34 of the 224 cases had any such act after the drop, so most had little chance to do harm.

The records still said such rules were held. For 2,295 pairs of a change and a rule, the reach of ADR-0853 answered "held" 219 times where the transcript showed the rule was not there.

### Growth is reported, never cut

- **The block.** When a launch's session block is longer than 4,000 characters, the attention report shows one `session_block_large` item for the repository (`observed`, non-blocking, `actionOwner: agent`, `requiresUserAction: false`). It carries the block's characters, the threshold, the number of rules and instructions, the three largest rules by ID and length, the number of rules still unplaced, and the launch time.
- **The endings.** The every-reply rules that end each prompt and tool answer get the same notice above 1,000 characters, as `every_reply_rules_large`.
- **No cut.** Nothing is shortened or left out because of its size.
- **Record.** The private file `.lervo/state/knowledge/session-block-size.json` keeps the newest measures. Each item clears when a later measure is at or under its threshold. On 2026-12-06 the block would be about 9,200 characters until derivation places the 18 rules.

## Rejected alternatives

- **The system prompt alone.** The replay shows it does not change progress lines. It is kept for keeping the rules present, not as the fix.
- **Every rule with no narrower scope at the end of each answer.** That is 8,870 characters on every prompt and tool call today. Only the rules the check placed in `every_reply` ride there.
- **The prompt ending first, the tool ending only if the scan falls short.** Most English progress lines follow tool results, so the prompt alone would reach about one in eight, and a second release would be needed to reach the rest. At 157 characters a call, the tool ending costs little.
- **Leave the snapshot `on`.** A resume would keep the first launch's text until compaction, which breaks "each time the session reopens".
- **A cap on the block or the endings.** The product owner ruled it out. A cut rule is a missed rule.
- **Write the rules into `CLAUDE.md` or `AGENTS.md`.** ADR-0719 rejected this: it ties core delivery to one provider's memory files, and Lervo can neither record nor observe it.

## Consequences

- **Every prompt and covered tool call.** Each prompt and covered tool answer in every session ends with the every-reply rules, today the language rule. The replay suggests this placement turns progress lines Korean.
- **Hosted sessions.** A hosted Claude session holds every rule with no narrower scope, and its owner instructions, in its system prompt from its first request, after each compaction, and after each reopen.
- **Cache.** A reopen renders the system prompt fresh. When the rendering matches the last one and the provider's cache is still alive, the reopen reads the cache. A `haiku` session resumed within the cache's lifetime with the same block read 24,242 tokens and wrote 431 with the snapshot `off`, and wrote 494 with it `on`. A reopen after the cache expired, or with a changed block, writes the whole conversation again. That was 669,114 to 745,441 tokens for the replayed session. Whether Claude Code's dynamic sections change the rendering between reopens was not measured. If they do, the next step is `--exclude-dynamic-system-prompt-sections`, which moves them into the first user message.
- **ADR-0719's follow-up** for hosted sessions without part handlers is replaced: their start carries the block instead.

## Verification

- **Hosted sessions.**
  - `packages/adapter-claude/test/hosted-session.test.ts`: a new and a resumed launch in both modes pass `--append-system-prompt-file` and `--system-prompt-snapshot off`. A launch without `systemPrompt` passes neither. An executable whose `--help` lacks the flag gets neither, and the launch reports `session_block_unsupported`.
  - `packages/adapter-contract`'s hosted-session checks: an adapter without `systemPromptFile` refuses `systemPrompt`.
  - `apps/cli` launch tests: a start, a reopen, and a room participant's launch each write a block from the current set and instructions. The block's first line holds no knowledge version. A set that cannot be built is said so, never sent in part.
- **Hooks.**
  - `apps/cli` hook tests: with evidence and a matching launch ID, part handlers print none of its rules. Without the launch ID in the environment, they deliver as ADR-0719 says. A changed rule is delivered in full.
  - A superseded rule is told as no longer applying, with its successor.
  - The prompt answer and the pre-tool answer for a file tool, `Bash`, `WebFetch`, and an `mcp__` tool each end with every `every_reply` rule in full, in a session with or without a block. The second group's answer carries nothing else.
- **Attention items.**
  - `session_block_large` and `every_reply_rules_large` appear above their thresholds and clear at or under them.
  - With the policy's `conversation.language` set and no rule placed in `every_reply` that fixes it, `conversation_language_mismatch` appears (ADR-0729).
- **Live run.** A hosted launch, a resume after a rule change, and a compaction each show the current block in the request's system blocks (`api-request-shape`).
- **After release and install.**
  - **Start.** The scan starts once `lervo knowledge rules show rule_c57d6e8be3fe72776cb83c26` shows the rule placed in `every_reply`, at the time that placement was recorded. Until then the endings carry no language rule and the scan would measure nothing of this decision. Derivation gives no rule priority. While the language rule is unplaced, `conversation_language_mismatch` says so.
  - **Report.** The Korean share of progress lines beside the baseline of 35 out of 62, separately after a prompt and after a tool result, and with and without a thinking block.
  - **Bar.** 90% Korean or more in each group of at least 30 lines.
  - **Below the bar.** The finding goes back to this decision before any other placement is tried.
