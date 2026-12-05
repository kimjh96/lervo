# ADR-0728: Carry the owner rules for every reply in the session system prompt

Status: `proposed`
Decision date: 2026-12-05
Amends: [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (hosted sessions, and which rules apply to every action), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (reach and actions)
Related: [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), [Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md), [ADR-0613](../../execution/applications/0613-host-provider-clis-in-a-first-party-development-environment.md)

## Context

The owner's language rule is `rule_c57d6e8be3fe72776cb83c26`: "All language in the conversation is Korean, without exception." Agents still wrote English progress lines. pli_8054b728 found why. A progress line is usually written straight after a tool result, without a thinking block. The context just before it is English: tool output, and the Lervo context that hooks attach to each turn. The language rule reaches the session once, at its start or when the rules change, and is not attached again.

- **Progress lines.** After 10:10 UTC on 2026-12-05, 14 sessions wrote 62 progress lines just before a tool call. Of the 41 written in a message with a thinking block, 32 were Korean. Of the 21 written without one, 18 were English.
- **Eren's session.** It received the rules in full at a `PreToolUse` at 09:52:02. Its `SessionStart` at 10:13:37 said "0 more owner rules", and its next 5 progress lines were English.
- **Juno's session.** It was compacted at 10:04:59 and received 14 rules in full again at a `PreToolUse` at 10:05:06. Of its next 15 progress lines, 14 were Korean.

Two causes stand behind this.

- **Rules arrive as conversation text.** Under ADR-0719, rules for every action come as hook output at a session start, clear, or compaction, and with tool calls until the session holds them all. A resume runs no part. Hook output sits in the conversation, so it moves further back with every tool result.
- **Almost every rule applies to every action.** Scope derivation sets a rule's reach to `repository` when it governs how agents work "anywhere in the repository or in conversation, such as language, collaboration, reviews, release batching, or process". Its actions are only `commit`, `push`, `merge`, and `claim`, so a rule about a pull request, a review, a release, or handing work over cannot be narrowed. On 2026-12-05, 18 of the 23 rules in force had no narrower scope. They take about 11,300 characters, and each session start and catch-up carries all of them.

The product owner set the direction for pli_e717ff27 (Yuna, quoted):

- "정말 모든 행동에 해당하는 소수의 소유자 규칙(언어, 말투, 프로세스를 멈추지 않기)은 provider 어댑터를 통해 에이전트 세션의 시스템 프롬프트로 넘겨 주세요. 세션을 다시 열 때마다 새로 넣어 주세요." (Pass the few owner rules that truly apply to every action, such as language, tone, and not stopping work, to the agent session's system prompt through the provider adapter, and put them in again each time the session reopens.)
- "나머지 규칙: 범위를 다시 나눠서, 해당하는 행동을 할 때만 전달되게 해 주세요." (Rescope the other rules so they arrive only at the actions they cover.)
- "늘어나는 경우: 상한으로 자르지 말고, 일정 크기를 넘으면 알리기만 해 주세요." (When the set grows, do not cut it at a cap; only give notice above a set size.)

### What Claude Code 2.1.330 does with an added system prompt

Each run below used the `haiku` alias in a scratch repository, and the transcripts were read afterwards.

- **A resume keeps the old text by default.** `--append-system-prompt` adds text to the system prompt. `--system-prompt-snapshot` is `on` by default: the first request's system prompt is recorded, and "every later request and resume sends the record as-is, even when a later launch passes different text, until the conversation is compacted". A session started with the code word PELICAN, then resumed with WALRUS, still answered PELICAN. Resumed again with `--system-prompt-snapshot off` and BADGER, it answered BADGER.
- **Compaction keeps the launch's text.** In one `stream-json` process started with `--system-prompt-snapshot off` and the code word IBEX, a turn ran, `/compact` ran, and the next turn answered IBEX. The compact summary did not contain IBEX. The request after compaction carried IBEX in its system blocks: Claude Code records each request's system blocks in the transcript as an `api-request-shape` entry. Resumed processes behaved the same with the snapshot `on` (CRANE) and `off` (HERON).
- **Codex.** Codex CLI 0.173.0 reads a `developer_instructions` configuration key, which `-c` can set. The run that would show it reaching the model failed, because the owner's configured model is refused for a ChatGPT account. Codex's behavior is therefore unverified.

## Decision

### Two reaches, and actions for conversation work

Scope derivation chooses one of two reaches for a rule. The repository-wide reach is removed.

- **`every_reply`.** The rule governs how the agent writes or proceeds in every reply, whatever it reads, changes, or runs. Examples are the language of the conversation, the tone of replies, and carrying work on until it is done. The rule keeps no narrower scope.
- **`narrower`.** The rule governs particular files or particular actions. Paths work as before. Actions can now be any of the following.
  - `edit`: any write, for a rule about changing code wherever it is.
  - `commit`, `push`, `merge`, `claim`: as before.
  - `pull_request`: `gh pr create` or `gh pr edit`.
  - `review`: `gh pr review`, `gh pr comment`, or `lervo work done` with `--approve` or `--problem`.
  - `release`: `git tag` with a tag name, `gh release create`, or a package script named `release` or `release:…` whose last segment is `prepare`, `tag`, or `publish`.
  - `assign`: `lervo work assign`, `lervo work ask`, `lervo work return`, or `lervo workspace start`.

  The shell classifier that already finds `commit` and `push` finds these too, the same for every provider whose session runs shell commands. Action delivery and the denial of a write or action whose rules the session lacks apply to the new actions as they do to the old ones.

The check judges `every_reply` as strictly as `narrower`: a proposal of `every_reply` is accepted only when the independent check agrees. A rule placed there reaches every reply of every session, so a mistake costs every session context.

An unsure derivation keeps the scope the rule's text names, as now: no narrower scope when it names none, so the rule still applies to every action. Each rule whose derivation was decided under the old reaches with no narrower scope is derived again. Its decision has no `reachScheme: 2` field, and that alone makes it due. A narrower scope decided earlier stays.

### The session block

The session block is built from two parts:

- **Owner rules.** Each owner rule in force with no narrower scope, in full: the set of ADR-0719, read through the same loader, so it is never part of a set. After derivation this is the `every_reply` rules and any rule still waiting for a scope.
- **Owner instructions.** The agent's instructions from the owner, and its default instructions, as the room block prints them today. "Tone" in the product owner's direction is a persona or habit instruction, not an owner rule, so this is where it comes from.

The block opens with one line naming the knowledge version and the rule-set digest. A set that could not be read or built is said so in the block, with `lervo knowledge rules`, and never replaced by part of a set.

### Hosted launches carry it in the system prompt

- **Contract.** The adapter contract gains `HostedLaunchIntent.systemPrompt`: the session block's text and the path of a private file for it. Only an adapter that declares `systemPromptFile` takes it. Its launch returns `systemPromptFile`, the path and content that the session host writes before the process starts, as it writes the settings file.
- **Claude.** The Claude adapter declares `systemPromptFile` and passes `--append-system-prompt-file <path> --system-prompt-snapshot off` in both conversation modes, on a new session and on a resume. With the snapshot `on`, a resume would keep the block of the session's first launch.
- **Every launch.** A start, a reopen, and a room participant's launch each build the block again from the set and the agent's current instructions. A reopened session therefore gets the rules and instructions of the moment it reopens, and compaction keeps them.
- **Changes during a session.** A running process keeps the block it started with. A rule that changes during a session is delivered by hooks in full at its new hash, as now.
- **Codex.** Codex keeps `systemPromptFile: false` until a real Codex session shows that `developer_instructions` reaches the model. This is a follow-up.

### Hooks in a session whose launch carried the block

- **Evidence.** The launch leaves evidence, keyed by the provider session ID, in the private file `.lervo/state/terminal-integration/session-prompt/<session>.json`. It holds the launch time, each rule with the content hash written, and the digest of the owner instructions written.
- **Session start and compaction.** The part handlers of ADR-0719 print no rule that the evidence holds at its current hash. The base block's room text leaves out the owner instructions that the evidence holds at their current digest. Both stay in the system prompt after compaction.
- **Tool calls and prompts.** These count those rules as delivered, and record them in `knowledge.delivery.recorded` as `loaded` at the launch. The block was handed to the provider, which proves `loaded`. Lervo claims `injected` only once a transcript reader shows the text in a request's system blocks, which this decision does not add.
- **Missing or old evidence.** Evidence that is missing, unreadable, from another session, or older than the session's newest launch counts for nothing, and the hooks deliver as ADR-0719 says.

Sessions that a person starts in a terminal get no system prompt from Lervo and keep ADR-0719's delivery.

### Growth is reported, never cut

- **Notice.** When a launch's session block is longer than 4,000 characters, the attention report shows one `session_block_large` item for the repository. It is `observed`, non-blocking, `actionOwner: agent`, and `requiresUserAction: false`. It carries the block's characters, the threshold, the number of rules and instructions, the three largest rules by ID and length, the number of rules still waiting for a scope, and the launch time.
- **No cut.** The block is never shortened, and no rule is left out because of its size.
- **Record.** The private file `.lervo/state/knowledge/session-block-size.json` keeps the newest launch's measure. The item clears when a later launch is at or under the threshold.
- **Threshold.** 4,000 characters is about ten rules of today's typical length. On 2026-12-05 the block would be about 11,800 characters until derivation places the 18 rules.

## Rejected alternatives

- **Keep delivering every-reply rules only as hook output.** That is the cause above: the text moves back behind English tool results.
- **Attach the rules to every prompt or tool call.** That costs the whole set on every call, and it is still conversation text before the tool results that follow.
- **Leave the snapshot `on`.** A resume would keep the first launch's text until compaction, which breaks the product owner's "each time the session reopens".
- **A cap on the block.** The product owner ruled it out. A cut rule is a missed rule.
- **Keep the `repository` reach and add only the system prompt.** All 18 rules would ride in every system prompt, and nothing would bring them before the actions they govern.
- **Decide reach by keywords in a rule's text.** Reach is meaning, which derivation judges in any language, and an independent check confirms it.
- **Write the rules into `CLAUDE.md` or `AGENTS.md`.** ADR-0719 rejected this. It ties core delivery to one provider's memory files, and Lervo can neither record nor observe it.

## Consequences

- A hosted Claude session has the every-reply rules and its owner instructions in its system prompt from its first request, after each compaction, and after each reopen. Progress lines written straight after a tool result are written with them in context.
- Rules about pull requests, reviews, releases, and handing work over arrive before those actions instead of at every session start.
- Each reopen renders the system prompt fresh, so its first request misses the provider's prompt cache once.
- Derivation runs again for the rules decided under the old reaches. A full cycle takes one provider call, and a rule that needs a check takes two cycles, so placing 18 rules takes about 36 cycles. Until a rule is placed, it rides in the block and in ADR-0719's delivery as now.
- ADR-0719's follow-up for hosted sessions without part handlers is replaced: their start carries the block instead.

## Verification

- `packages/adapter-claude/test/hosted-session.test.ts`: a new and a resumed launch in both modes pass `--append-system-prompt-file` and `--system-prompt-snapshot off` and return the file, and a launch without `systemPrompt` passes neither.
- `packages/adapter-contract`'s hosted-session checks: an adapter that does not declare `systemPromptFile` refuses `systemPrompt`, and one that declares it returns the file at the intent's path.
- `apps/cli` launch tests: a start, a reopen, and a room participant's launch each write a block built from the current set and instructions, and a rule changed between two launches appears changed in the second. A set that cannot be built is said so, and never sent in part.
- `apps/cli` hook tests: with evidence for the session, part handlers print none of its rules and the room text leaves out its instructions; a rule changed after the launch is delivered in full; evidence of another session or an earlier launch counts for nothing.
- `packages/adapter-contract/test/shell-actions.test.ts`: each command listed for `pull_request`, `review`, `release`, and `assign` is found, and look-alikes are not, such as `gh pr view`, `lervo work done` without a verdict, `git tag -l`, and `pnpm release:completion:check`.
- `packages/repository-knowledge` derivation tests: `every_reply` needs an agreeing check; a decision without `reachScheme: 2` and with no narrower scope is due again; a narrower one is not.
- `session_block_large` appears above 4,000 characters and clears at or under it.
- A live run with Claude Code: a hosted launch, a resume after a rule change, and a compaction each show the current block in the request's system blocks (`api-request-shape`).
- After release and install, a scan of the transcripts after the release reports the Korean share of progress lines beside the baseline above (from 10:10 UTC on 2026-12-05: 35 of 62 Korean).
