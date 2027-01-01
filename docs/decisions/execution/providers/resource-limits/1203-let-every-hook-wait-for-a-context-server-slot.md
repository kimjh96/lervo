# ADR-1203: Let every hook wait for a context server slot

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1046](../../../knowledge/store/delivery-evidence/1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (only a prompt waited), [ADR-0677](../hooks/0677-serve-concurrent-hooks-in-context-server-lanes.md) (a tool hook or a Stop was declined at once), [ADR-0816](../hooks/0816-name-what-held-each-slot-at-a-busy-decline.md) (a busy decline is noted when the hook's wait is over)
Related: [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), pli_79910f06b1930eefba5e8d59

## Context

Claude Code gives a tool hook 10 seconds. A hook that passes them gives no answer, so a rule it chose does not arrive with that call. The transcripts of Claude sessions on the owner's Mac hold 61 such Lervo hooks on 2026-12-31 (UTC) and 99 from 2027-01-01T00:00Z to 05:19Z, nearly all of them tool hooks.

The context server is rarely the one that was late: in the same hours of 2027-01-01 it answered 8 tool hooks after more than 10 seconds. The other hooks ran in their own process or never reached the server. From 03:35Z to 05:29Z:

- 16 of the 39 hooks that timed out began within 3 seconds before a `busy` decline. At a random moment the chance of that is 3.3%.
- The server declined 87 tool hooks as `busy`, so about 18% of the declined ones passed the limit.

A declined tool hook starts cold: it loads the runtime and opens the store itself. On a copy of the live stores at a load of 43, twelve such hooks one at a time took a median of 3.4 seconds and at most 5.7, of which 1.1 seconds was processor time. Three and six at once had a p95 of 6.2 and 4.9 seconds. None passed 10 seconds on the copy, which has less to deliver than a live session.

The server declined these hooks at once, although a prompt in the same place waits up to 350 ms ([ADR-1046](../../../knowledge/store/delivery-evidence/1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md)). The launcher waits the same 500 ms for `A` whatever the hook's kind.

## Decision

- **Every hook waits.** A tool hook, a batch hook, or a Stop that finds the server and every lane busy waits up to 350 ms for a slot, as a prompt does. When none became free, it is declined as `busy`, as before.
- **A prompt goes first.** A free slot takes the prompt that waited longest. With no prompt waiting, it takes the other hook that waited longest. A person waits for a prompt, and a declined prompt loses its prepared context.
- **A commit's checks count Git's first answer.** Before a `git commit`, two steps of the tool hook ask Git which commit point runs in the checkout. They waited for that answer outside their own limits, so a Git that stood still held the hook past the provider's 10 seconds. The question now counts toward each step's limit, and a step that runs out of time says that it did not check.
- **No time limit grows.** The wait lies inside the 500 ms the launcher already gives the server. The provider's limits and the hook's own budgets stay as they are.

The sources are `apps/cli/src/terminal-context-waiting-hooks.ts`, `apps/cli/src/terminal-context-server.ts`, `apps/cli/src/knowledge-freshness-gate.ts`, and `apps/cli/src/decision-comparison-checkout.ts`.

## Rejected alternatives

- **A longer limit for tool hooks.** Every slow call would hold its agent longer, and the cold start would remain.
- **A third lane.** ADR-1046 rejected it for prompts: it costs a loaded runtime all day. The comparison below shows that most declined hooks needed a slot only a moment later.
- **One line in arrival order.** Tool hooks outnumber prompts by far, so a prompt would wait behind them and lose its context more often than today.

## Consequences

- The same build with and without this change, on the copy, at a load of 29 to 35. Each worker sent `PreToolUse` hooks one after another, with a random pause of 300 ms on average, in two runs of 9 seconds per version:

  | Workers | Declined before  | Declined after  | Slowest `A` before | Slowest `A` after |
  | ------- | ---------------- | --------------- | ------------------ | ----------------- |
  | 2       | 7 of 36 (19%)    | 1 of 32 (3%)    | 555 ms             | 292 ms            |
  | 5       | 74 of 128 (58%)  | 15 of 96 (16%)  | 640 ms             | 579 ms            |
  | 8       | 194 of 262 (74%) | 70 of 158 (44%) | 789 ms             | 677 ms            |

  A worker whose hook is declined at once asks again sooner, so the runs without the change hold more hooks. The launcher leaves a server whose `A` takes over 500 ms: that was 14 of 151 accepted hooks before and 11 of 200 after.

- A hook that is declined after all starts its own process up to 350 ms later than before.
- A tool hook can now hold a slot that a later prompt needs. The prompt then waits for it, ahead of every other waiting hook.
- The cause of the other 23 of the 39 timeouts is unknown. A tool hook also has no end of its own for all its steps together: each step's limit counts from that step's start.

## Verification

- `apps/cli/test/terminal-context-waiting-hooks.test.ts`: each kind of hook waits and is served once a slot is free, a prompt is served before a tool hook that waited longer, and a tool hook is declined within the launcher's 500 ms. With the former decline at once, three of these fail. With arrival order alone, the prompt's fails.
- `apps/cli/test/git-commit-point-limit.test.ts`: with a Git that does not name its hooks folder, both steps answer within their limits and say what they did not check. Both tests fail on the former code.
- **Not measured yet:** the installed product. pli_79910f06b1930eefba5e8d59 counts timed-out hooks and `busy` declines there the same way.
