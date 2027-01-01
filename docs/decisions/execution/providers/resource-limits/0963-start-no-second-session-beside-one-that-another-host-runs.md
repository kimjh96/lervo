# ADR-0963: Start no second session beside one that another host runs

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0821](0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md) (which sessions are resting, and when a continued transcript is removed)
Related: [session claims](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md#session-claims), pli_fe17f1dc

## Context

ADR-0821 gives a resting agent a new session once its transcript reaches the bound, and later removes the transcript of the session it continues. Both steps depend on knowing that the earlier session rests. A session host told the core only of the sessions it runs itself.

On 2026-12-25 two session hosts with their own state directories but the owner's launch records opened conversations whose agents worked under the installed one. Four agents each got a second session at once. In a reproduction with two session hosts, some runs also removed the transcript of a session that still ran.

## Decision

- **A session host names the sessions others claim.** It sends `claimedSessionDigests` on `room.join` and `core.open`, only to a core that lists `session.claimed`. The core counts those sessions as running, and the session host refuses to start one with `session_held_elsewhere`, so the launch fails visibly.
- **A new session does not start beside the one it continues.** The names cover only claims, and at most 256 of them, so the core can still plan a new session in place of one that runs. Right before the start, the session host therefore checks the session that `continues` names as it checks the session it starts: it claims it, whatever the number of claims, and reads the process table. When that session runs, the start is refused with `session_held_elsewhere`. When this session host runs that session itself, no claim or process table is needed, and the start is refused with `continued_session_runs`. The host cannot leave that case to the core: session hosts share the launch records, so another host's launch that rotated hides the running session behind its successor, and the core then answers the host that runs it with the successor. When the process table cannot be read, the start is refused with `session_processes_unread`, and the next launch tries again. `apps/ade/session-host/src/claims.rs` keeps the claims and their names, `apps/ade/session-host/src/start_claims.rs` checks a start against them, and `apps/ade/session-host/src/start_index.rs` keeps the name of the continued session for later starts.
- **Every start until the new session ran knows what it continues.** A refused start leaves a launch record that already names the new session, so the next launch only starts that session. Until it has run, the core therefore names `continues` on each of its launches to a session host that carries the conversation. The session host also keeps the name (`continues.<session>`) before it checks anything. Without both, the second open after a refusal started the new session beside the running one (seen on 2026-12-25 with the first version of the check).
- **A session that runs elsewhere keeps its transcript.** Right before it removes a continued transcript, the core also reads the process table (`apps/cli/src/session-processes.ts`). A process that names the continued session, such as a terminal's `claude --resume` or a provider whose session host died, keeps the transcript, and `continues` stays for the next rested launch. A process table that cannot be read removes nothing and holds the removal debt of ADR-0821 with the reason `session_processes_unread`, because what runs is then unknown. `removal_failed` stays for a removal that was tried, or whose note could not be written.

## Consequences

- Until a core and a session host that know `session.claimed` are both installed, a second session can still start.
- A session without a claim, such as a terminal's `claude --resume`, is not among the names. The checks above stop a second session and a removal beside it, but the core still plans the new session, and its launch fails until the running process ends.
- A session host that checks the continued session prevents the second start with any core, as long as it was the one that got the launch that rotated. With a core that names `continues` only on that launch, another session host that opens the conversation later does not learn it. A core that reads the process table prevents the removal with any session host.
- When more than 256 sessions are claimed, another host's refused launch can still leave the record of a successor. The host that runs the earlier session then refuses that successor, and the agent gets no turn there until the earlier session ends: each delivery fails with `continued_session_runs`. Choosing the running session again would need the core to read continued sessions wherever it reads launch records, and is not part of this decision.
- Each start that `continues` a session reads the process table once more, and so does each removal. On 2026-12-25 one read of 717 processes on the owner's Mac took 38 ms at the median and 55 ms at p95 (40 reads, load average 21).

## Verification

- Tests that a session claimed elsewhere resumes past the bound, is chosen over a resting one, and keeps its transcript, and that only a core that lists `session.claimed` is told.
- Session-host tests that a session does not start beside the one it continues, both when another session host claims that one among more than 256 claims and when only a process without a claim runs it, and not at a later open whose launch no longer names it (`apps/ade/session-host/tests/claims.rs`).
- A session-host test that a session does not start beside the one it continues when the same session host runs that one (`apps/ade/session-host/tests/claims.rs`).
- Tests that an open and a join name what a new session continues again until it has run, and an open only to a session host that carries the conversation (`apps/cli/test/workspace-start-command.test.ts`).
- Tests that a process that names the continued session keeps its transcript, and that an unreadable process table removes nothing and holds the debt (`apps/cli/test/hosted-session-rotation.test.ts`, `apps/cli/test/session-processes.test.ts`).
