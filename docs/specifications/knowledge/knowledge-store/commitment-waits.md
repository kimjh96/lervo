# Commitment waits

Status: `proposed`
As of: 2026-12-01

This page holds the detailed rules of [ADR-0696](../../../decisions/coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md) part 2 for when a commitment's wait ends, how a hand-off bounds each holder's comments, and how the forge is polled. The ADR states the decision; this page states the rules the gate and event resume apply.

## When a wait ends

A wait records when it began (`since`).

- `review_commented` and `room_answered` are events, so they end it only when they happen strictly after that time. A wait captured from a turn begins when that turn started, so a review or an answer that arrived during the turn ends it rather than being missed, while the answer that started the turn does not.
- A review or comment ends a `review_commented` wait unless a session of the agent holding the commitment at that moment made it. An earlier holder's comment from while it held the commitment is excluded, such as its request for re-review, but its review after the hand-off counts like anyone's. Each giver's `decision` version names its receiver on the same subject and records when it passed the commitment on, so the check follows that chain back from the current holder to each holder's period, with no new field. A period begins when the commitment was handed to that holder and ends when that holder handed it on; the first holder's period has no start, because `since` already bounds it, and the current holder's has no end. So the current holder's review from before it received the commitment counts too. `hand` writes the receiver's commitment and the giver's `decision` with one hand-off time, so the periods meet exactly. The walk visits each hand-off version once, so a commitment that returns to an earlier holder (A to B to A) ends the walk, and both of A's periods are excluded. Every agent posts through the same forge account, so the author on the forge cannot tell them apart; the `PostToolUse` hook that sees the agent's own `gh` call records it as that agent's. A review or comment found only by polling, with no session it is attributed to, ends the wait.
- `ci_completed`, `pr_merged`, `pr_closed`, and `tag_published` are states, so a wait on them ends as soon as the state holds, even when it held before the wait was recorded. `ci_completed` is the state of one head: a run that finishes on an older head after a push does not end it, and checks that finished on the current head before `since` do. A head with no checks yet does not end it, because the forge creates checks a few seconds after a push. A head that still has none 10 minutes after the wait began, such as when path filters skipped every workflow, makes the wait unchecked with the reason `no_checks`, never ended.
  - A summary of another commit than the anchor's `commit`, or than the current head, makes the wait unchecked with `checks_other_commit`: another commit's result never ends it. A commit the forge does not know, as after a force-push, makes it unchecked with `commit_unknown`.
  - The anchor check reads checks for an open pull request only. A `ci_completed` wait on a pull request that was merged or closed is unchecked with `pull_request_ended`, so the turn's end names it instead of the wait stalling silently. An open pull request whose checks were not read yet waits.

## A hand-off that was not finished

When one commitment is held by two agents with no giver's `decision` linking them, because `hand`'s second write failed, the receiver's wait is unchecked with the reason `handoff_incomplete`, never ended by the giver's comments. Two agents hold one commitment when their commitments share the subject and an identical `waitsOn`, `since` included, which `hand` copies; the same subject alone can be two agents' separate work.

## A wait that could not be checked

A wait that could not be checked keeps the commitment waiting, so the gate does not refuse a turn on it. It is not a silent pass: the anchor check records why it could not check, and session start names the wait as unchecked until a later check finds its outcome.

Session start labels each open commitment's wait the same way: the wait function's outcome, from the same inputs, as happened, waiting, or unchecked with its reason. It reads them only at session start and only when the agent has a waiting commitment, with one anchor check. When any memory item in the store does not read, every label is unchecked with `store_unreadable`, as at the gate, because the item could be a giver's hand-off the holder chain needs.

## Forge observations

Event resume keeps what it saw happen on the forge in `forge-observations.json`, beside the host's `hosted-launches.json`. There is one file per host, shared by every session, because one agent's session can make the review that ends another agent's wait. It is a cache. `agent.commitment.resumed` is the durable record; the file covers the time before event resume records it, such as a review posted in the turn that captured its wait.

- **Writers.**
  - A Lervo session's tool hooks write `hook` records for each merge, close, review, comment, or release tag push its own `gh` or `git push` call makes. `PreToolUse` writes them when the command starts, open, with the provider's tool call ID; `PostToolUse` closes them when it ends. A provider or an older hook that gives no start writes them at the end only. The hooks read the call's command; decoded tool activity carries no input and is not a source.
  - The reader finds the command wherever it sits in the line: after `;`, `&&`, or `||`, inside `if`, `while`, or a subshell, or behind `timeout`, `nice`, `env`, `command`, `exec`, `nohup`, or `time`. It also reads `gh api` POSTs to a pull request's issue comments (`issues/N/comments`), reviews (`pulls/N/reviews`), and review comments (`pulls/N/comments`). It writes only a command it reads exactly, with its pull request or tag known. A runner option it does not know, an expanded operand, or a directory change before the command makes it write nothing.
  - The forge poll writes a `poll` record for each review and comment it reads on a pull request a `review_commented` wait names.
  - Each write rewrites the file to its bound under the file's lock, as the launch records do.
- **Fields.**
  - `anchor`: a pull request (`repository`, `number`) or a tag (`name`).
  - `event`: `pr_merged`, `pr_closed`, `review_commented`, or `tag_published`.
  - `agentId`: the agent whose session made it, from that session's launch record, never from `LERVO_AGENT_ID` or the resident server's environment. It is null for a session without a launch record, and for every `poll` record. A session whose launch record does not read writes nothing.
  - `source`: `hook` or `poll`.
  - `occurredAt`: when the command started, or, for a record written only at the end, when it ended; for a `poll` record, when the forge says the review or comment was made.
  - `endedAt` and `toolUseId`, for `hook` records only: when the command ended, absent while it runs, and the provider's tool call that closes it.
  - `forgeId` and `ownAccount`, for `poll` records only: the review's or comment's forge ID, so a later poll adds it once, and whether the forge account Lervo's sessions post as wrote it.
- **Bound.** At most 512 records, oldest dropped first. A record older than 7 days is dropped too, except a `hook` record after `keepHooksAfter`, while the file is under 512 records.
- **`keepHooksAfter`.** The oldest `since` of an open `review_commented` wait, which event resume keeps current, or null when none is open. A holder's own review after `since` keeps its `hook` record as long as the wait is open.
- **Privacy.** A record holds identifiers, enumerated names, and times. It never holds command text, a review's or comment's body, or a provider session ID.
- **Attribution.** Every agent posts through one forge account, so a comment is attributed when a wait is evaluated:
  - Only a `poll` record is a review or comment. A `hook` record never is one, because a command that exits 0 may have posted nothing, such as `gh pr review 908 --approve -b x; echo done` on the account's own pull request.
  - A comment of the shared account takes the agent of the `hook` records whose command was running when the forge made it: from the command's start to its end, or 15 minutes after its start while no end was recorded, or the 2 minutes before the end of a record written only at the end. When none ran then, the records nearest within 10 seconds of clock skew count instead. All of those records must name one agent; the latest started of them is used, and each record is used once. So a comment in a chain that runs long, such as `gh pr comment 908 -b x && gh pr checks 908 --watch`, is still its session's.
  - When those records name different agents, as when two agents' commands overlap on one pull request, or include a session without an agent, such as the owner's own terminal, the comment is `unattributed` and none of the records is used. Two overlapping commands cannot tell whose comment is whose, and matching each comment to the nearest record could hand a holder's own comment to the other agent.
  - A comment of the shared account that no `hook` record names is `unattributed`: it may be a holder's own, from a command the reader could not read or from a provider without a hook source, Codex today. It leaves the wait unchecked with `observation_unattributed` unless another comment ends it, and never ends it.
  - A comment of another account, such as the owner's own account, counts as anyone's.
- **What outlives the file.** An `agent.commitment.resumed` record for the item and the wait's event, newer than `since`, ends a `review_commented` wait too. Event resume writes it only after the wait function said `ended`, so a review the 7-day bound later drops cannot reopen a wait event resume already ended. A file that cannot be read is replaced at the next write; a comment whose `hook` record it held reads as unattributed afterwards.
- **Failure meaning.**
  - A missing file holds no observations.
  - A file that cannot be read, or that holds a record that is not one, leaves every `review_commented` wait unchecked with `observations_unreadable`. It never ends one.

## Forge polling

The product owner decided this bounded poll on 2026-12-01 ([ADR-0696](../../../decisions/coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md) part 2).

- GitHub tells a client that CI finished only by webhook, which a local core cannot receive, or by being asked.
- The bound: the core asks only while at least one open commitment waits on a forge event. It uses one request per interval for all waited anchors, every 60 seconds, so at most 60 requests an hour, about 1% of the 5,000-an-hour limit the anchor check shares. `gh run watch` is not used, because it asks every 3 seconds per run.
- **When it runs.** The resident checks every repository registered on the host when it starts, so a wait whose holders are all idle is still polled after an update or a crash, and again at each turn's end in a repository.
- **When it stops.** The poll stops when no commitment waits on something a poll can change. A wait that ended is not polled again, and neither is a `ci_completed` wait its last decision left unchecked for a reason no later read changes: `pull_request_ended`, `commit_unknown`, or `no_checks`. One unchecked with `checks_other_commit`, or with a reason the anchor check gave such as `forge_unreachable`, is polled again: right after a push, the head and the commit whose checks the forge reports can differ for a moment.
- **A failed poll.** Every failure is written to the resident's log. A poll that failed is tried again after 1, 2, 4, and 8 minutes, then every 15. Only a forge Lervo cannot use at all, `forge_unavailable` (no `gh`, or no login), waits until the waits change. One alias that names nothing, such as an issue number or a pull request the account cannot read, makes `gh api graphql` exit with an error but still prints the other aliases' data: those still decide, and the failed alias's anchor names nothing, so only its wait is unchecked (`not_found`).
- **Delivery.** Event resume delivers a wait that ended once. It records `agent.commitment.resumed` after the delivery; a record the store cannot take waits in the gate's pending marker and is recorded first in the next round, and the failure is written to the resident's log. The resident remembers the delivered wait by its item and `since`, so the same line is not sent again. A delivery no session can take is tried again on its own, after 1, 2, 4, 8, then 15 minutes, up to 8 attempts, each failure logged; its wait is not polled meanwhile.
- **When checks count as finished.** A `ci_completed` wait ends when the commit has at least one check, the status-check rollup is neither pending nor expected, and every check suite on the commit is completed, a queued, requested, or in-progress suite counting as pending. A commit with more than 50 check suites is never counted as finished. Two gaps remain. A workflow that another one creates later, through `workflow_run`, has no suite until it starts, so a wait can end before it. And a suite an installed app creates but never runs stays queued, which keeps the wait waiting.

## Verification

A `ci_completed` wait recorded after the current head's checks finished is actionable at once; a run finishing on an older head after a push leaves it waiting. A merged pull request ends a `pr_merged` wait and never a `pr_closed` one. A review posted during the turn that captured the wait ends it; the first holder's own comment in the turn that captured its commitment, such as a request for re-review, and the answer that started the turn do not. After a hand-off, the giver's "please re-review" comment from before the hand-off does not end the receiver's wait, and a review the giver posts after the hand-off does. A commitment handed from A to B and back to A excludes A's comments from both of A's periods. A review the receiver posted before it received the commitment ends its wait. In A to B to A, A's second period starts at the hand-off from B. Two agents with commitments on the same subject but different waits are not reported as `handoff_incomplete`. A hand-off whose giver's `decision` was not written leaves the receiver's wait unchecked with `handoff_incomplete`. A `ci_completed` wait recorded right after a push, before any check exists, stays waiting, and becomes unchecked with `no_checks` if none appears within 10 minutes. A `ci_completed` wait on a merged or closed pull request is unchecked with `pull_request_ended`, and one whose commit the forge does not know is unchecked with `commit_unknown`.

With the forge unreachable, every turn end the gate allows names each unchecked wait and its reason, not only the first.

A repeated hand-off: after the giver's write fails, running `hand` again leaves the receiver's commitment unchanged and writes the giver's `decision` with the receiver's first `recordedAt`. A hand-off to an agent holding a different commitment on the same subject is refused with `commitment_subject_taken`, and neither agent's entry changes.
