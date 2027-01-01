# ADR-1222: Tell a head left out of a landing what it conflicts with at once

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 3: a head that conflicts with an earlier one no longer waits for the next landing)
Related: [ADR-1083](1083-join-with-git-a-head-that-github-alone-calls-a-conflict.md), [ADR-1214](1214-land-one-head-without-a-pull-request-of-its-own.md), `pli_56c44ce3d23eede98d340381`

## Context

A head that did not join a landing because of a conflict stayed in the queue without a word to its requester. Only the landing's body named it, with "The next landing tells which". Two things were wrong with that.

- **It waited for the landing to end.** #3416 was left out of #3435 at 12:30:49Z on 2027-01-01 and of #3441 at 13:14:17Z. Its status changed at 14:21:52Z, 111 minutes after the first. Git could have told the cause at 12:30Z: #3416 and #3428, an earlier head of both landings, change the same place of `test-and-merge-flow.md`.
- **The next landing often did not tell.** The step asked what a head conflicts with only when no other head had joined before it. With others before it, a head that conflicted with `main` itself was left out again. #3136 was left out of six landings.

From 2026-12-29 to 2027-01-01, 35 of 150 landings left 31 pull requests out. 21 of them were told after a median of 77 minutes, and 223 at the longest. Nine got a new head before they were told. One, #3069, landed as it was, after the landing that had left it out failed.

## Decision

1. **The step asks Git at once.** When a head does not join, Git merges it alone with `main`, and then with each head that joined before it, in their order. The first conflict is the cause.
2. **A conflict with `main` ends the request at once,** with `landing_conflicts_with_main`, whatever joined before it.
3. **A conflict with an earlier head ends it too,** with `landing_conflicts_with_head`, which names that pull request. The status is written once the landing stands, so a landing that did not open takes nobody out. The requester's `land` ends at its next look, within two minutes.
4. **The requester decides what follows.** Merging the named head into the branch prepares the change while the landing is still checked. Asking again for the same head waits for what becomes of the other one: it joins the next landing when that one failed.
5. **When only several heads together conflict with it,** the status says so without a number.
6. **When Git cannot tell, the head stays in the queue,** with the line `landing_head_waits` in the log and its number in the body, as ADR-1083 decides for every Git that cannot answer.

`scripts/quality/lib/landing-left-out.mjs` holds this.

## Alternatives

- **Telling the requester and keeping the head in the queue.** It needs one more form of the request, and its requester would still have to push a new head in 30 of the 31 cases. Asking again is one command.
- **A comment on the pull request.** No agent is called by one. The end of `land` starts the requester's next turn.

## Consequences

- A head that carried a limit from a failed landing loses it when it leaves, as it does on every other way out of the queue.
- Each conflict costs a fetch of the heads before it, at most nine, and one local merge for each.
- **Not covered:** a head asked for while a landing is open is compared with nothing until the next landing is built.
- **Rollback.** Revert the change. No status or branch keeps a form that the older code does not read.

## Verification

- `scripts/quality/test/landing-step.test.mjs`: the head told of an earlier one, and of `main` behind others; the same head asked for again when the other one landed and when it failed; several heads together; a Git that cannot tell; and a landing that did not open. `landing-lone.test.mjs` covers a landing that ends up with one head, and `landing-git-merge.test.mjs` the question to real Git.
- Git itself, asked about #3416 on the commits of #3441: no conflict with `main` and four of the five heads, and one with #3428.
- **Not seen yet:** a real head that is told this way. The first one after this lands is read, with its time.
