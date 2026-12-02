# ADR-0699: Wake agents from Lervo, not from GitHub

Status: `accepted` (the owner's direction of 2026-12-02)
Decision date: 2026-12-02
Amends: [ADR-0696](0696-let-agents-finish-what-they-take-without-being-woken.md) part 2 (event resume and its forge polling), and [ADR-0697](0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md) (a merge or a tag as evidence of progress)

## Context

CLI 0.80.0 could wake an agent when a pull request merged, its checks finished, a review came, or a tag appeared. To know, it asked GitHub once a minute, and a hook around every shell call recorded what an agent's own `gh` and `git push` commands did.

The owner had asked for the opposite on 2026-12-01: an agent told once finishes the work and works with its teammates without being woken, and Lervo does not patch that over with a periodic monitor. On 2026-12-02 the owner rejected a Lervo that works by GitHub pull requests.

## Decision

1. **Lervo does not watch GitHub to wake an agent.** The minute poll, the wake on `ci_completed`, `review_commented`, `pr_merged`, `pr_closed`, and `tag_published`, and the hook around shell calls are removed. Opening and publishing knowledge as pull requests is an owner rule and stays.
2. **A commitment waits only for a teammate's answer, `room_answered`.** `lervo agent commitment wait`, `lervo agent memory record --waits-on`, and capture take no other event. One of the five retired names is refused with `agent_memory_wait_retired`, which names `room_answered` instead.
3. **The wait for an answer ends.** Nothing recorded the end of a `room_answered` wait, so it never ended (`pli_9066255d`). It now ends once any message of the awaited agent reached the holder after the wait began, read from the room's own records (`room.mention.recorded` and `room.mention.delivered`). That counts progress and the notice of a turn that was cut off: one needless look costs a turn, and a wait that never ends is a stall.
4. **A stored wait on GitHub stays as it is.** It still reads, and session start shows it as no longer watched. Nothing ends it, wakes its holder, or refuses a turn over it. ADR-0700 moves it to a work record, so this decision ships with that move and not before it.
5. **Old settings and sessions keep working.** Each write of a repository's provider settings removes Lervo's `--observe` handlers and keeps the user's. A session that still runs one gets an empty answer. `forge-observations.json` and its markers are no longer read or written; they are a cache and are left on disk.
6. **Loop detection counts no merge and no tag.** It counts what Lervo itself sees: commits and pushes, commitments, and plan changes.

7. **The anchor check asks no forge and no remote.** The knowledge resident's check every 10 minutes, the `Stop` gate's check, and the one before a captured commitment's wake read only this host: plan items, files, and the checkout's own tags. A pull request is `unverified` with `forge_not_asked`, so a merge closes no commitment by itself.

## What still reads GitHub

- Checking a pull request named as evidence when an entry is recorded or captured. ADR-0700 removes it.
- The sweep of finished conversations, and publishing knowledge as pull requests.

## Consequences

- An agent that needs to know of a merge, a review, or a release asks the teammate who does it, and waits for that answer. The answer is its next turn.
- An event outside Lervo that no teammate reports starts no turn.
- `agent.commitment.resumed` is recorded no more. The event type stays, so stored events still read.

## Verification

- A stored `pr_merged` wait is unchanged after a look and a `Stop`: no wake, no refusal, no message.
- A pull request anchor is `forge_not_asked` without running anything, and a tag is read from a checkout that has no remote.
- A wait for a teammate survives another teammate's message, and ends when the awaited one's message was delivered.
- Every retired event is refused by name, from the command, from `--waits-on`, and from capture.
- Settings lose Lervo's `--observe` handlers and keep the user's, with or without spaces in the file.
