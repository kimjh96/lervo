# Agent commitments and the Stop gate

Status: `active`
As of: 2026-12-01

This page holds part 1 of [ADR-0696](https://github.com/kimjh96/lervo/pull/886): the commands an agent records its commitments with during a turn, and the `Stop` gate that keeps a turn from ending while the agent holds work it can do now. A commitment is an ADR-0693 entry of kind `commitment` ([agent memory entries](agent-memory-entries.md#commitments)); this page adds no storage of its own.

## Commands

```text
lervo agent commitment add --subject <subject> --closes-on <ref>... [--text <text>] [--anchor <ref>...] [--root <path>] [--json]
lervo agent commitment done <item> --evidence <ref>... [--root <path>] [--json]
lervo agent commitment wait <item> (--on <event> --anchor <ref> | --on room_answered --from <agent-id>) [--root <path>] [--json]
lervo agent commitment hand <item> --to <agent-id> [--root <path>] [--json]
lervo agent commitment withdraw <item> [--root <path>] [--json]
```

- **Who records.** The caller is the agent the command's provider session runs as. The session is one the command's environment names (`CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`), and its hosted launch record names the agent; `LERVO_AGENT_ID` must name the same agent. Every session variable the environment sets is looked up, because a provider started inside another inherits the outer session's variable: the session whose record names `LERVO_AGENT_ID` wins, then any whose record names an agent, as for [agent memory](agent-memory-entries.md). Each of these is refused with `agent_not_caller`: `--agent`, with any value; a session with no launch record naming an agent, such as the owner's terminal; and an `LERVO_AGENT_ID` that names another agent. So a session acts only as the agent its launch record names, and an environment whose `LERVO_AGENT_ID` disagrees with that record is refused. Impersonation by a same-user process that sets both variables, the provider session ID and `LERVO_AGENT_ID`, is out of scope: every agent runs as the same OS user, and session IDs are readable in the launch records by that user. An agent changes only its own commitments; `<item>` that is not the caller's open commitment is refused with `commitment_not_held`.
- **The item.** An argument that starts with `memory_` is the commitment's ADR-0693 item ID; any other names a subject among the caller's own items. A refusal always names the item ID.
- **At once.** Each command writes a store version through the same write and evidence check as `lervo agent memory record`, so the `Stop` gate reads it in the same turn. Below schema 21 the store holds no memory, and each command is refused with `agent_memory_unavailable`.
- **`add`** records a commitment on a new or existing subject, with what closes it and no wait. Its text is `--text`, or the subject.
- **`done`** records the commitment as a `result` on the same subject, with its evidence. The evidence is checked as a result's is: a commit, a pull request, a tag, or a done plan item.
- **`wait`** records what the commitment waits on, `waitsOn`, beginning when the command runs: `ci_completed`, `review_commented`, `pr_merged`, or `pr_closed` with `--anchor pr:<ref>`; `tag_published` with `--anchor tag:<name>`; or `room_answered` with `--from <agent-id>`, an answer in the session's conversation, stored as `room_answered:<agent-id>`. `--from` with any other event, and `--anchor` with `room_answered`, are refused.
- **`hand`** gives the commitment to an active teammate, which holds it from then on. It writes two versions with one `recordedAt`, the hand-off time, the receiver's first:
  - the receiver's commitment on the same subject, keeping the giver's text, `closesOn`, and `waitsOn`, `since` included, so the wait neither restarts nor drops;
  - the giver's `decision`, whose text is exactly `Handed to <agent ID>.` (`agentMemoryHandedTo` reads it back), and whose anchors keep the commitment's anchors and `closesOn`.
  - A receiver that already holds a different commitment on the subject is refused with `commitment_subject_taken`, and an agent outside the active team with `commitment_receiver_invalid`.
  - If the giver's write fails, both agents hold the commitment, and running `hand` again finishes it, reusing the receiver's `recordedAt` so the holders' periods still meet. Until then a wait they share is unchecked with `handoff_incomplete`.

- **`withdraw`** closes a commitment Lervo captured from a turn that took on no such work. It writes a `decision` on the subject whose text is exactly `Withdrawn: not a commitment.`, so the gate no longer counts the item. Only a commitment whose current version came from capture (`turn_capture`) can be withdrawn; the caller's own word, including a commitment it gave a wait or received in a hand-off, is refused with `agent_memory_withdrawal_refused` ([commitment waits](commitment-waits.md#withdrawing-a-commitment-captured-by-mistake)).

## The Stop gate

The `Stop` hook of an agent session checks the agent's commitments after the conversation's reconciliation. The agent comes from the session's hosted launch record, keyed by provider and provider session ID, never from the hook's environment: the resident context server answers `Stop`, and its environment may name whichever agent started it, or none. A session without a launch record naming an agent, such as the owner's own terminal, is never gated. If the launch records cannot be read, the turn ends with a `systemMessage` saying that the commitments were not checked; no event is recorded, since no agent is known.

1. **Read.** The gate reads the agent's open commitments from the store. Below schema 21 the gate is off: it reads nothing, records nothing, and lets the turn end. A store, or a memory item in it, that cannot be read is not a pass (below).
2. **Check.** One anchor check covers what closes each commitment and the anchor each waits on, at most 16 anchors, within 4 seconds of the hook's 15-second budget. A commitment whose condition already holds, such as a merged pull request, closes as a `result`, as the resident closes it ([results Lervo observes](agent-memory-entries.md#results-lervo-observes)), and does not block.
3. **Sort.** Each remaining commitment is actionable or waiting. It is actionable when it waits on nothing, or when its wait `ended`. One exported function, `commitmentWaitOutcome` in `agent-commitment-wait.ts`, decides each wait as `ended`, `waiting`, or `unchecked` with a reason, for the gate and event resume alike. Its input is the wait, the anchor check's states, the `agent.commitment.resumed` records, the reviews and comments observed on the wait's pull request, every version of the items on the commitment's subject, and the time now. The module exports every type the input names.
   - `pr_merged`, `pr_closed`, `tag_published`, and `ci_completed` are states, read from the anchor check, so a state that held before the wait began still ends it. `ci_completed` reads the pull request's CI summary (`headSha`, `checkCount`, `allCompleted`, `conclusion`) for the anchor's `commit`, or else the current head: finished checks end it, passed or failed. A head with no checks waits, and becomes unchecked with `no_checks` 10 minutes after `since`. A summary for another commit than the anchor's or the head is unchecked with `checks_other_commit`, and a commit the forge does not know with `commit_unknown`. The anchor check reads CI for an open pull request only: a merged or closed one is unchecked with `pull_request_ended`, and an open one whose checks were not read yet waits ([commitment waits](commitment-waits.md#when-a-wait-ends)).
   - `review_commented` ends on an observed review or comment after `since` that no holder made while it held the commitment. The function walks the holder periods back from the current holder through the givers' `Handed to <agent ID>.` decisions, each version once. A comment of another forge account has no author, so it ends the wait, and so does a `sharedAccount` one: the shared forge account wrote it while no agent's session was posting or calling the forge unread, such as the owner's web review, unless a holder in the chain records none of its own calls (`unrecordedAgents`, Codex today). A comment marked `unattributed`, one the shared forge account wrote that no single agent's recorded command names while an agent's execution window was open, never ends it: it may be a holder's own, so unless another comment ends it, the wait is unchecked with `observation_unattributed`. A matching `agent.commitment.resumed` record after `since` also ends the wait. Comments that could not be read at all, `null`, leave it unchecked with `observations_unreadable` ([commitment waits](commitment-waits.md#forge-observations)). Event resume passes every comment it observed, unfiltered. When an attributed comment after `since` needs the chain and an item on the subject has more than the 32 versions the gate reads back, the wait is unchecked with `handoff_chain_unreadable`, never ended.
   - `room_answered` ends on an `agent.commitment.resumed` record with the item's ID, newer than `since`, from the awaited agent.
   - A wait whose anchor the check could not verify is unchecked, with the check's reason. So is a wait two agents share after an unfinished hand-off (`handoff_incomplete`). An unchecked wait keeps its commitment waiting. A wait the function cannot decide yet waits: it neither blocks the turn nor passes it unchecked.
4. **Refuse.** While the agent holds an actionable commitment, the `Stop` is refused. The reason names each actionable commitment by subject and item ID, and the only ways to end the turn: `done`, `wait`, or `hand`, or `withdraw` for a commitment Lervo captured from a turn that took on no such work. Acknowledging a commitment, restating it, or saying it will be done later does not end the turn.
5. **Bound.** The gate refuses at most 3 times in one turn. It counts refusals itself, per session, in `.lervo/state/knowledge/agent-memory/gate/`, keyed by the session's sha256, and never reads `stop_hook_active`, which not every provider sends. The session's next prompt resets the count, and a `Stop` that names another provider turn (`turn_id`, which Codex sends) than the one counted starts it again. The fourth `Stop` ends the turn and records `agent.commitment.unfinished`. If a prompt's hook fails before it resets the count, and the provider names no turn, the next turn starts with the earlier count: it ends sooner, never later.
6. **Unchecked waits.** A `Stop` the gate allows names every unchecked wait and its reason in the answer's `systemMessage`, at every such `Stop`. The session's next prompt carries the same lines once, since a long session may see no session start.

Events are recorded only after the anchor check, from what it confirmed ([commitment events](commitment-events.md)). Each refusal records `agent.commitment.gated`. An event the event store cannot take waits in the private marker `pending-events.json`, beside the counts, at most 64 events, and the next gate in the repository records it first. An event's ID derives from its type and payload, so recording it again changes nothing. The refusal or `systemMessage` says the record waits; if even the marker cannot be written, it says so.

### When the gate cannot check

The gate never lets a turn end as if it had been checked:

- Hosted launch records that do not read end the turn with `agent.commitment.gate_unchecked` and `reason: launch_records_unreadable`, recorded with no agent. That covers a file that is not valid JSON, is larger than its 1 MiB bound, is not a regular file, or cannot be read for any reason but its absence, and this session's newest record when it is malformed. Only an absent file, or a file that reads and holds no record of the session, or one naming no agent, is no agent session and passes. The operating attention report names such turns in a `commitment_gate_unchecked` item for the last 24 hours. The four commands refuse in such a session with `launch_records_unreadable`.

- A store that cannot be opened or read, or a memory item that does not parse, ends the turn with `agent.commitment.gate_unchecked` and `reason: store_unreadable`.
- A refusal count that cannot be read or written ends the turn with `reason: gate_state_unavailable`: without its count the gate could refuse without end.

The turn's `systemMessage` says that the commitments were not checked.

### What the lead sees

A turn that ended as `unfinished` or `gate_unchecked` leaves a notice in `commitment-notices.json` beside the hosted launch records. When that session's turn finishes, the core shows it once as a room line in the agent's conversation:

- `commitment_unfinished`: "Juno ended a turn after 3 refusals with 2 commitments it could still do: memory_…, memory_…";
- `commitment_gate_unchecked`: "Juno's turn ended without Lervo checking its commitments (store_unreadable)".

The notice holds the agent, the conversation, the item IDs, and the reason, never commitment text. It is dropped after an hour if no turn end shows it. This pull request shows the line to the conversation's lead only; delivering `unfinished` to the product owner is plan item `pli_ef9715d9fec1de535c9ea55b`.

### Providers

The gate's answer uses the `Stop` hook's `decision: block` with its `reason`, which both providers give the model, and `systemMessage`, which they show. Its check reads the store, the plan ledger, and the forge through the anchor check, and nothing from a provider, so it is the same for Claude Code and Codex.
