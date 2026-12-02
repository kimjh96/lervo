# Agent commitments

Status: `active`
As of: 2026-12-01

This page holds the commands an agent records its commitments with during a turn. A commitment is an ADR-0693 entry of kind `commitment` ([agent memory entries](agent-memory-entries.md#commitments)); this page adds no storage of its own. [ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md) replaces them with work records, and removed the gate that refused the end of a turn.

## Commands

```text
lervo agent commitment add --subject <subject> --closes-on <ref>... [--text <text>] [--anchor <ref>...] [--root <path>] [--json]
lervo agent commitment done <item> --evidence <ref>... [--root <path>] [--json]
lervo agent commitment wait <item> --on room_answered --from <agent-id> [--root <path>] [--json]
lervo agent commitment hand <item> --to <agent-id> [--root <path>] [--json]
lervo agent commitment withdraw <item> [--root <path>] [--json]
```

- **Who records.** The caller is the agent the command's provider session runs as. The session is one the command's environment names (`CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`), and its hosted launch record names the agent; `LERVO_AGENT_ID` must name the same agent. Every session variable the environment sets is looked up, because a provider started inside another inherits the outer session's variable: the session whose record names `LERVO_AGENT_ID` wins, then any whose record names an agent, as for [agent memory](agent-memory-entries.md). Each of these is refused with `agent_not_caller`: `--agent`, with any value; a session with no launch record naming an agent, such as the owner's terminal; and an `LERVO_AGENT_ID` that names another agent. So a session acts only as the agent its launch record names, and an environment whose `LERVO_AGENT_ID` disagrees with that record is refused. Impersonation by a same-user process that sets both variables, the provider session ID and `LERVO_AGENT_ID`, is out of scope: every agent runs as the same OS user, and session IDs are readable in the launch records by that user. An agent changes only its own commitments; `<item>` that is not the caller's open commitment is refused with `commitment_not_held`.
- **The item.** An argument that starts with `memory_` is the commitment's ADR-0693 item ID; any other names a subject among the caller's own items. A refusal always names the item ID.
- **At once.** Each command writes a store version through the same write and evidence check as `lervo agent memory record`, so it is stored at once. Below schema 21 the store holds no memory, and each command is refused with `agent_memory_unavailable`.
- **`add`** records a commitment on a new or existing subject, with what closes it, a plan item or a tag, and no wait. Its text is `--text`, or the subject.
- **`done`** records the commitment as a `result` on the same subject, with its evidence. The evidence is checked as a result's is: a commit, a tag, or a done plan item. A pull request is refused.
- **`wait`** records the teammate whose answer the commitment waits for, `waitsOn`, beginning when the command runs: `room_answered` with `--from <agent-id>`. `--anchor` is refused. A wait on a pull request, its checks, a review, or a tag is refused with `agent_memory_wait_retired` ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)).
- **`hand`** gives the commitment to an active teammate, which holds it from then on. It writes two versions with one `recordedAt`, the hand-off time, the receiver's first:
  - the receiver's commitment on the same subject, keeping the giver's text, `closesOn`, and `waitsOn`, `since` included, so the wait neither restarts nor drops;
  - the giver's `decision`, whose text is exactly `Handed to <agent ID>.` (`agentMemoryHandedTo` reads it back), and whose anchors keep the commitment's anchors and `closesOn`.
  - A receiver that already holds a different commitment on the subject is refused with `commitment_subject_taken`, and an agent outside the active team with `commitment_receiver_invalid`.
  - If the giver's write fails, both agents hold the commitment, and running `hand` again finishes it, reusing the receiver's `recordedAt` so the holders' periods still meet.

- **`withdraw`** closes a commitment Lervo captured from a turn that took on no such work. It writes a `decision` on the subject whose text is exactly `Withdrawn: not a commitment.`, so the item is no longer a commitment. Only a commitment whose current version came from capture (`turn_capture`) can be withdrawn; the caller's own word, including a commitment it gave a wait or received in a hand-off, is refused with `agent_memory_withdrawal_refused` ([commitment waits](commitment-waits.md#withdrawing-a-commitment-captured-by-mistake)).

## The Stop gate

There is none. Lervo never refuses the end of a turn for work an agent holds ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)).

### When the gate cannot check

CLI 0.80.0 recorded `agent.commitment.gate_unchecked` then. Nothing records it now ([commitment events](commitment-events.md)).
