# ADR-0719: Deliver every repository-wide owner rule in full from a set built once

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md) (delivery of rules with no narrower scope)
Amended by: [ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md), [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [ADR-0841](0841-move-the-rule-sets-position-past-versions-that-left-the-rules-unchanged.md), [ADR-0941](delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (a start's parts count for the session, not its subagents), [ADR-0965](../../execution/grounding/0965-answer-a-query-with-documents-and-their-best-passages-first.md) (a query in an open turn points to the rules)
Amended by: [ADR-0970](call-acts/0970-print-the-rules-for-written-files-at-the-start-that-emptied-them.md) (the start after an emptied context also prints the scoped rules for the files the turn wrote)
Amended by: [ADR-1046](delivery-evidence/1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (a prompt whose hook failed or was not served ends with the rules for every reply)
Amended by: [ADR-1050](call-acts/1050-give-every-session-the-rules-its-words-are-judged-by-whatever-act-their-scope-names.md) (the set also holds each narrower rule that is judged in the agent's words)
Amended by: [ADR-1096](call-acts/1096-give-a-start-enough-parts-for-every-rule-its-session-is-due.md) (eight part handlers)
Amended by: [ADR-1101](delivery-evidence/1101-keep-a-prompts-answer-within-what-the-provider-shows-whole.md) (the room a prompt has for rules not yet received)
Amended by: [ADR-1168](../../execution/providers/resource-limits/1168-start-a-session-past-the-transcript-bound-with-its-earlier-sessions-context.md) (the part handlers also run at a `fork` start)
Related: [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), [ADR-0677](../../execution/providers/hooks/0677-serve-concurrent-hooks-in-context-server-lanes.md), [operating attention report contract](../../../specifications/execution/operating-attention/report-contract.md)

## Context

On 2026-12-04 the owner saw sessions receive only part of the owner rules. Hooks reported "Applied owner rules: incomplete; 2 complete clauses prepared" next to "Lervo context degraded (hook_deadline_exceeded)". In Juno's recorded session `a9866d9d`, the prompt at 08:49 UTC carried two rules, and the room rule `rule_177a0e8b58c8af7e0286aebc` was not among them. The product owner's correction (pli_31b00a35) replaced an earlier short-form plan (pli_7a3536b8): no short form and no trimming on a fallback path.

Four paths cut the rule list:

- **The failed prompt hook's fallback.** It packed rules into 2,048 bytes in path order, which is rule ID order. That is the "2 complete clauses" line.
- **Each delivery's character budget.** A session start carried only `required` rules within 2,000 characters, and none of the 22 rules in force is `required`. Each tool call then carried 1,500 characters, two or three rules, chosen by weight and then by rule ID, since every rule had the same weight and scope. The rest were named as "Also applies, not shown for space". A turn with few tool calls never received the later rules.
- **The hook deadline.** A session start or tool call that ran out of its time answered with no rules at all.
- **`lervo knowledge query`.** It packed rules into 12 KiB in path order and reported "14 complete clauses prepared; 8 omitted". Context preparation for managed runs used the same 12 KiB.

All 22 rules apply to every action. Their delivered text took 11,300 characters. Claude Code takes each hook handler's answer into the model's context whole up to 10,000 characters. A longer answer is saved to a file, and the model sees a 2,000-character preview. On 2026-12-04, with Claude Code 2.1.330, three `SessionStart` handlers of one group answered 8,500, 8,500, and 12,000 characters. The model saw the first two whole, and only a preview of the third. The limit is per handler.

## Decision

### One set, built when the rules change

- **What is in it.** Every owner rule in force with no path, role, phase, or action scope, whatever its weight or dormancy, and since [ADR-1050](call-acts/1050-give-every-session-the-rules-its-words-are-judged-by-whatever-act-their-scope-names.md) every other rule in force that is judged in the agent's words. Each rule is delivered as its full text without the frontmatter, then the documents it names. The set is in rule ID order. The order only makes parts deterministic: every rule is delivered, so none ranks above another.
- **Where it lives.** One private file per project beside the knowledge store: `<store directory>/delivery/repository-rules.json`. Every checkout and worktree of the project on the host reads the same file, as they read one store version (`rule_73ebb907f72f2ffa9e369aae`). A file per checkout would let two checkouts deliver different sets. The file is a rebuildable projection of the store (invariant 4).
- **When it is built.** The store's writer rebuilds it after each version that adds, changes, or removes an owner rule or its lifecycle profile. A failed rebuild leaves the old file, which the next hook finds stale.
- **What it records.** The store version, its rule-set and delivery-set digests, the newest store event when the rules were read, the build time, the rules with their content hashes and delivered text, and any rule that could not be read.
- **While the repository holds its rules**, the set is built for each hook from the checkout's rule files, since they differ per checkout, and nothing is kept.

### How a hook reads it

- **Fresh.** The hook reads the file and checks it against only the store events after the position it records. The set is stale when a later version touched an owner rule or a rule profile, or a migration ran. A hook that finds it current moves its position past the versions it read ([ADR-0841](0841-move-the-rule-sets-position-past-versions-that-left-the-rules-unchanged.md)). No model is called, no context server is asked, and the store's log is not replayed.
- **Missing, unreadable, or stale.** The hook builds the whole set in process from the store, writes the file, and delivers the whole set. It never delivers part of a set.
- **The store does not open.** The hook opens it read-only first, and creates it as the base block's hook does when this host never made it, so a repository whose rules are still its own files builds its set all the same. When it still does not open, the hook delivers the set it found and says in the session that Lervo could not check it against the store. With no set and no store, it says in the session that it delivered none and names `lervo knowledge rules`.
- **No deadline drops it.** Reading the set runs outside the hook budgets that end other work.
- **Each miss is recorded** in the repository's private file `.lervo/state/knowledge/repository-rule-set-misses.json`: the time, the reason (`missing`, `invalid`, `stale`, `unchecked`, or `unbuildable`), and the hook. It keeps the last day, at most the newest 32. While it holds a miss, the attention report shows one `repository_rule_set_missed` item (`observed`, non-blocking, `actionOwner: agent`, `requiresUserAction: false`) with the count, the first and newest times, and the count per reason. A miss is never a silent pass (`rule_71ba2fb394f82b0827829cd2`).

### Where it is delivered

- **Session start, clear, and compaction.** Claude settings get one Lervo group of four `SessionStart` handlers with the matcher `startup|clear|compact`, each running the terminal hook with `--rule-part 1` to `--rule-part 4`. Each handler prints one part: the version line, a heading `Owner rules that apply to every action, in full (part n of m):`, and whole rules up to 8,400 characters. A rule longer than a part cannot reach the model whole in any hook answer: part 1 names it by ID with `lervo knowledge rules show <rule-id>`, and it is never sent as a cut-off preview counted as delivered. A resume keeps the transcript, so no part runs. Four parts hold about 34,000 characters, three times the set of 2026-12-04. A set that needs more parts says so in the fourth, and the rest come with the first tool call.
- **The base block's handler** reads whether the merged settings run part handlers for the start's source, and then leaves the rules for every action to them. It runs beside them and cannot see their answers, so it never counts their rules as delivered (Bora, review of #1145).
- **Evidence of what each part printed.** Each part handler leaves the rules it printed, with the content hash it printed and whether it named the rule, in a private file keyed by the session and by the transcript size at the start: `.lervo/state/terminal-integration/rule-parts/<session>.<transcript size>.<part>.json`. The session's next prompt or tool call takes the evidence of the start its epoch names, counts exactly those rules as delivered at the hashes printed, and records them as loaded at the start in `knowledge.delivery.recorded`, so the transcript observer checks them from the start's position. A part that failed, timed out, printed nothing, or printed a text that changed since leaves no evidence for a rule at its current hash, and that call sends the rule in full. Evidence of an earlier start of the session is removed unread, and any a day old is removed.
- **Tool calls and prompts.** Each answer first carries the rules its scope selects, within their 1,500-character budget, as before. Then it carries every rule for every action that the session has not received, in full, within its own room: up to 4,000 characters for Claude and 1,500 for Codex, and at least one whole rule. The rest are deferred to the next answer, which says how many follow. Only a rule longer than one part of the provider's answer is named by ID in place of its text, once per session until it changes, and listed in `omittedRules` with reason `character_limit`; no rule is left out. This covers a session whose settings have no part handlers, a Codex session, and a rule added during a session. A write or action whose rules the session had not received is denied once per scope, as before.
- **A prompt whose hook failed, and a prompt the context server could not take,** carry the rules for every reply in full (ADR-1046), or no owner rule rather than part of them. An answer that carries none says so and names `lervo knowledge rules`.
- **`lervo knowledge query` and managed-run context** prepare every applicable rule in full, within 512 KiB, which the instruction packer's bound of 64 rules keeps well below.

Rules with a path, role, phase, or action scope keep the delivery of ADR-0687 and #1060: they come before the reads and actions their scope covers, within the budget, and the ones that do not fit are named by ID.

### Where it does not reach

- **Codex sessions** have no session start. Their prompts and tool calls carry the rules in 1,500-character steps, each prompt again, since Codex's compaction cannot be observed. Codex runs Lervo's hooks only in a path its owner trusted.
- **A hosted session whose settings come from Lervo** rather than the repository gets no part handlers yet. Its session start carries the rules that fit 2,000 characters, and its tool calls carry the rest. Follow-up: add the part handlers to `hostedTerminalHooks` and check that a hosted session's start delivers every part.
- **Settings older than this release** have no part handlers until `lervo upgrade --apply` merges them. Until then, a session's start and first tool calls carry the rules in steps.
- **A runtime older than this release** refuses `--rule-part` as an unknown argument and answers nothing, so a part handler from newer settings adds nothing until the runtime is upgraded.

## Rejected alternatives

- **A short form of each rule.** The owner's correction rules it out; a summary can drop a condition or an exception.
- **One larger hook answer.** Claude Code saves an answer over 10,000 characters to a file, and the model sees a 2,000-character preview.
- **Delivering parts across the session start, the first prompt, and the first tool calls.** Parts would depend on session state that the launcher's cached prompt answer cannot keep, and a compaction mid-turn would wait for a tool call. Separate handlers need no state.
- **A file per checkout.** Two checkouts of a project could deliver different sets, and a fresh worktree would start without one.
- **An import of the set from `CLAUDE.md`.** It would tie core delivery to one provider's memory files, and Lervo could not record or observe it.

## Consequences

- A Claude session's start, clear, or compaction gives the model every rule that applies to every action, before its first answer.
- Each such start runs four more short hook processes. Each reads one file and answered in 23 to 30 ms in process on 2026-12-04, and leaves one small evidence file that the session's next call removes.
- A rule change costs the writer one more read of the rules and one file write.
- Tool calls carry the rules for every action only when the session lacks some, so a session with part handlers sees them once.

## Verification

- `packages/repository-knowledge/test/knowledge-repository-rule-set.test.ts`: the set holds every rule in force with no narrower scope, in full; parts never cut a rule; the 22 rules of 2026-12-04, by ID and length, come in two parts with `rule_177a0e8b58c8af7e0286aebc`.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a session start takes every rule for every action whatever its weight; a tool call never omits one and defers what does not fit until the session holds all; a rule too long for one answer is named once, never loaded.
- `packages/repository-knowledge-runtime/test/repository-rule-set-file.test.ts`: staleness from later events only; a file that is not a set is never delivered.
- `apps/cli/test/terminal-rule-part-hook.test.ts`: in a store-authority repository, a part handler delivers the store's rules and builds the set once; an owner rule write rebuilds it with no miss; a missing set is rebuilt and recorded; a slow store still yields the whole set; with the store down, the found set is delivered and marked unchecked, and with no set nothing passes as delivered; the attention item.
- `apps/cli/test/terminal-hook-launcher-socket.test.ts`: with the context server down, and with one that takes the connection and never answers, the launcher runs a part handler in process at once and never asks the server.
- `apps/cli/test/terminal-degraded-context.test.ts` and `apps/cli/test/terminal-cached-base.test.ts`: a failed prompt hook and a prompt the context server could not take carry the rules for every reply whole or none, never part of them, and say so when they carry none.
- `apps/cli/test/terminal-rule-part-evidence.test.ts`: a printed part counts as delivered at the next call and is recorded as loaded at the start; a part handler builds the set in a repository whose store this host never made; with no evidence, the next call sends the rules; a rule changed after its part printed it is sent again; evidence of an earlier start counts for nothing.
- `packages/repository-knowledge/test/terminal-rule-part-handler.test.ts`: the settings merge, its idempotence, a shared group refused, and the part count per source.
- A replay of Juno's recorded session `a9866d9d` start on a copy of this host's store delivered all 22 rules in two parts of 8,222 and 3,708 characters, `rule_177a0e8b58c8af7e0286aebc` included: 150 ms when it built the set, 26 ms when it read it.
