# ADR-1046: End every prompt answer with the owner rules for every reply

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) and [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (a prompt whose hook failed or was not served), [ADR-0645](../../../execution/providers/hooks/0645-answer-an-unserved-prompt-from-the-cached-base.md) (what the cached base holds), [ADR-0677](../../../execution/providers/hooks/0677-serve-concurrent-hooks-in-context-server-lanes.md) (a prompt is no longer declined `busy` at once), [ADR-0531](../../../execution/providers/hooks/0531-bound-terminal-hooks-and-retain-degraded-context.md) (a degraded answer ends with the rules for every reply)
Amended by: [ADR-1112](1112-end-a-providers-own-notice-with-the-rule-titles-alone-and-name-no-rule-id-there.md) (a prompt the provider wrote itself ends with the titles), [ADR-1101](1101-keep-a-prompts-answer-within-what-the-provider-shows-whole.md) (a cached base beside long rules may hold less than its 4,096 bytes), [ADR-1203](../../../execution/providers/resource-limits/1203-let-every-hook-wait-for-a-context-server-slot.md) (tool hooks and Stops wait for a slot too)
Related: [ADR-1004](../../../execution/orchestration/governed-work/workstream-concurrency/1004-move-a-checkout-forward-when-another-checkout-advanced-its-workstream.md), [ADR-0816](../../../execution/providers/hooks/0816-name-what-held-each-slot-at-a-busy-decline.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)

## Context

In 24 hours counted on 2026-12-27, 39 of 1,241 Claude prompts on the owner's Mac (3.1%) got an answer that carried no owner rule and said so. Yuna counted them from the provider transcripts. Over about 25 hours there were 44 such answers. The hook's records and the code give three causes:

| Cause                         | Answers | What happened                                                                                                                                                                                                                       |
| ----------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knowledge_inspection_failed` | 32      | Up to CLI 0.106.5 a workstream that could not be verified threw, and the whole answer was dropped. ADR-1004 removed that cause; CLI 0.106.6 is the first release with it, and none followed its installation in the period counted. |
| Cached base                   | 8       | The context server was busy (6), absent (1), or did not answer (1). The launcher printed the cached base, which held no owner rule by decision.                                                                                     |
| `hook_deadline_exceeded`      | 4       | The hook ran in its own process and ran out of time. Two have stage records: query projection failed after 12,203 ms, and context assembly after 9,386 ms. For the other two the reason is unknown.                                 |

In 31 of the 44 turns the session's last launch came before the prompt, and its evidence says that the launch's system prompt carried the rules in full (`loaded`). In the other 13 the evidence kept is of a later launch, so it is unknown per launch.

ADR-0719 and ADR-0728 left the rules out of these answers for two reasons: part of the rules is worse than none, and a cached base can hold a rule retired since. The first still holds and needs only that the set comes whole or not at all. The second costs a prompt its rules every time, to avoid a rule at most 30 minutes old.

## Decision

- **The rules are read first.** A prompt's rules are read from its start, before any step that can fail or use up the time, and may take until the hook's existing deadline. An answer that is otherwise ready waits at most 1.5 seconds more for them.
- **A failed prompt ends with them.** The degraded answer ends with the full text of each rule placed in `every_reply`. Only when the set could not be read in time does it carry none, never part of them, and it says so and names `lervo knowledge rules`.
- **The cached base ends with them.** They follow the base's 4,096-byte cap instead of counting toward it, so no rule is cut. The base's first line says when it was prepared. A base is at most 30 minutes old and is refreshed at a served prompt once it is 5 minutes old. A rule that changed since then reaches the session at its next tool call, whose answer reads the current set.
- **Unread is not "no rule placed".** The rules are one of the base's reads and share its one second. When they could not be read or built in time, the base is not stored: the older base keeps its rules until it expires, and the checkout tries again after five minutes. A base without rules is stored only when none is placed in `every_reply`. The context server waits for a rules read that is still running, as for the base's other reads, before it takes the next hook.
- **A prompt waits for a slot.** A prompt that finds the server and every lane busy waits up to 350 ms, and each slot that becomes free takes the one that waited longest. The launcher already waits 500 ms for `A`, so no time limit grows. A prompt whose time is over is declined `busy`, as before. Tool hooks and Stops wait too since ADR-1203, and a prompt goes before them. The overflow still starts a lane.
- **No hook time limit was raised.**

The files are `apps/cli/src/terminal-hook-command.ts`, `apps/cli/src/terminal-prompt-hook.ts`, `apps/cli/src/terminal-every-reply-rules.ts`, `apps/cli/src/terminal-degraded-context.ts`, `apps/cli/src/terminal-cached-base.ts`, `apps/cli/src/terminal-context-server.ts`, `apps/cli/src/terminal-context-lanes.ts`, and `apps/cli/src/terminal-context-waiting-hooks.ts`.

## Alternatives not taken

- **A longer hook deadline.** It delays every slow prompt and still ends without rules when the time is over.
- **Rules read by the launcher.** The launcher has 70 bytes left of its 16,384, and it must not load the store.
- **A third lane.** It costs a loaded runtime all day for the few prompts that a short wait serves.

## Consequences

- A prompt can still get no rules when the set cannot be read in time. The answer says so.
- A checkout whose rules cannot be read for 30 minutes has no cached base left. A prompt the server cannot take then runs in its own process, as it does for any checkout without a base, and reads the rules itself.
- A prompt declined after its wait gets its cached base up to 350 ms later than before.
- Degraded and cached answers are not recorded with rule forms (ADR-0853), so for those turns the forms read as unknown, not as delivered.
- A cached base may show a rule that was retired or superseded up to 30 minutes ago.

## Verification

- `apps/cli/test/terminal-every-reply-rules.test.ts` and `apps/cli/test/terminal-every-reply-rules-late.test.ts`: a failed prompt and a cached base end with the rules, also when their read takes 2.5 seconds beside a slow answer; a read that never ends holds no ready answer to the deadline.
- `apps/cli/test/terminal-degraded-context.test.ts` and `apps/cli/test/terminal-cached-base.test.ts`: the answers say that they carry no rule only when they carry none, the cap never cuts the rules, and a base whose rules could not be read never replaces one that has them.
- `apps/cli/test/terminal-context-waiting-hooks.test.ts`, `apps/cli/test/terminal-context-server.test.ts`, `apps/cli/test/terminal-context-lanes.test.ts`, and `apps/cli/test/terminal-context-lane.test.ts`: waiting prompts are served in order, declined when their time is over, and forgotten when their client leaves.
- **Not measured yet:** an installed build. pli_a82f20ba counts one installed day the way Yuna counted the 39 of 1,241.
