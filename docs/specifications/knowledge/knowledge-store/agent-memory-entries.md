# Agent memory entries

Status: `active`
As of: 2026-12-01

This page holds the stored form of an agent's memory for [ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md), how it is captured and delivered, and the commands an agent records, shows, and recalls it with. [Agent memory](agent-memory.md) sets the directions; capture, delivery, and recall build on what this page defines.

## The item

An entry is the content of an `agent_memory` item in the project's knowledge store. Its item ID is `memory_` and the first 24 hex digits of the sha256 of the agent ID and the subject. One agent's entries on one subject are therefore one item: a later entry is a new version of it. It merges, never adds, and the earlier version stays in history. Recording the same entry again, apart from its record time, changes nothing.

The content is canonical JSON in CAS. Events carry only the item ID and its content hash, never the text ([events](events.md)).

| Field           | Meaning                                                                                                                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`.                                                                                                                                                                                                              |
| `agentId`       | The agent whose memory it is.                                                                                                                                                                                     |
| `workspaceId`   | The conversation it came from, or `null`.                                                                                                                                                                         |
| `subject`       | A short lowercase key, such as `knowledge-store/schema-21`: 1 to 80 characters of `a-z`, `0-9`, `.`, `_`, `/`, and `-`.                                                                                           |
| `kind`          | `result`, `decision`, `feedback` (a correction the agent received), or `commitment`.                                                                                                                              |
| `text`          | Trimmed, 1 to 600 characters.                                                                                                                                                                                     |
| `scope`         | `paths` (repository-relative globs, as rules use) and `actions` (`edit`, `commit`, `push`, `merge`, `claim`); empty is unscoped.                                                                                  |
| `source`        | `origin` (`agent_record`, `turn_capture`, or `observed`), the sha256 `sessionDigest` and the turn's `workDigest` when known, and `evidence`.                                                                      |
| `anchors`       | The live state the entry is about, in the anchor shape of [Lervo ADE rooms](../../execution/product-surfaces/ade-rooms.md): a pull request with an optional commit, a plan item, a tag, or a file and its sha256. |
| `closesOn`      | For a commitment only: the anchors whose change closes it, such as a merge.                                                                                                                                       |
| `waitsOn`       | For a commitment only, or `null`: the event it waits on ([commitments](#commitments)).                                                                                                                            |
| `rise`          | For a risen lesson: its role (`null` at `repository`), the entries it rose from, its shape (`procedure`, `instruction`, or `fact`), and when it rose ([learning as a team](#learning-as-a-team)).                 |
| `level`         | `agent` when written; `role` or `repository` for a lesson that rose.                                                                                                                                              |
| `turnEndedAt`   | For an entry captured from a turn: when that turn ended. Absent on an entry captured before it was kept.                                                                                                          |
| `recordedAt`    | When it was recorded.                                                                                                                                                                                             |

Each list holds at most 16 items.

## Commitments

A commitment is the agent's open work. It names what closes it in `closesOn`, and what it waits on in `waitsOn`. The event names are those of [ADR-0696](https://github.com/kimjh96/lervo/pull/886), so its `Stop` gate and event resume read the same values:

- `ci_completed`, `review_commented`, `pr_merged`, or `pr_closed`, on a pull request anchor;
- `tag_published`, on a tag anchor;
- `room_answered`, naming the awaited agent (`fromAgentId`) and, when known, the conversation, with no anchor.

`since` is when the wait began: when `record --waits-on` ran, or when the turn a capture read started, so an answer or review that arrives during that turn still ends it. Only `review_commented` and `room_answered` are events, so only one strictly after `since` ends the wait, never by a holder's own comment while it held the commitment. The rest are states and end it once they hold, whenever that happened. `ci_completed` holds once the pull request's current head, or the anchor's `commit` when it names one, has at least one check and every check finished. A run that finishes on an older head after a push never ends it, and neither does a head with no checks yet; one still without checks 10 minutes after `since` makes the wait unchecked with `no_checks`. A hand-off that was not finished leaves the wait unchecked with `handoff_incomplete`. ADR-0696's `happened` check applies these rules, as [commitment waits](commitment-waits.md) states them; this entry only stores the wait. `pr_merged`, `pr_closed` (closed without merging), and `tag_published` hold once the pull request or tag is so. A commitment is **actionable** when it waits on nothing or its wait has ended, and **waiting** otherwise. A check of a wait returns `{ happened }` or `{ unchecked: <reason> }`. An unchecked wait counts as waiting, so a gate never refuses a turn on a wait it could not check, and session start names it unchecked with the reason. `agentMemoryCommitmentState` derives the state; nothing stores it. Recording the subject again replaces the wait, and a closed commitment's result carries none.

An agent records, finishes, waits on, and hands over its commitments during a turn with `lervo agent commitment`, and its `Stop` gate reads them at once ([agent commitments and the Stop gate](agent-commitments.md)).

## Evidence

Evidence is a commit, a pull request, a plan item, a tag, or a file and its sha256. Lervo checks every piece before it writes, and never takes an agent's word for a result:

- A **commit** must exist in the checkout, and a **tag** must point at a commit.
- A **plan item** must exist in the plan ledger. For a result it must be `done`.
- A **pull request** must exist on the forge. For a result it must be open or merged; one closed unmerged shows none.
- A **file** must have the named content hash. A file supports a decision or feedback but never proves a result.

A result must name at least one commit, pull request, tag, or plan item. Named evidence that does not exist refuses the entry with `agent_memory_evidence_missing`. A check that could not finish, such as an unreachable forge, refuses it with `agent_memory_evidence_unverified` and its reason. Nothing is written in either case, and nothing is passed unchecked.

## Open commitments

A commitment ends only by its result on the same subject, a newer commitment, its own `closesOn`, a hand-off, or a withdrawal of one Lervo captured by mistake. A `decision` or `feedback` entry on the subject of an open commitment is refused with `agent_memory_commitment_open`, so it never ends the commitment with nothing fulfilled. It goes on another subject. One exception is a hand-off (ADR-0696): `recordAgentMemory` with `handoff: { receiverId }` accepts a `decision` over the giver's open commitment only when the receiver already holds the same commitment on the subject, with equal text, `closesOn`, and `waitsOn` (`since` included), recorded at the decision's own `recordedAt`, the hand-off time. The receiver's commitment is written first, so the commitment is never held by no one, and a retried hand-off reuses that time. Anything else with the option, including a hand-off to oneself and a `feedback` entry, is refused with `agent_memory_handoff_unmatched`; without it, with `agent_memory_commitment_open`. The receiver's item is read at its current version, by its ID from the receiver and the subject; an item that does not parse holds nothing, and a read that fails fails the write. A hand-off to oneself is refused because it would name the giver's own item. A retry can stay refused for good: once the receiver changes or closes its commitment before the giver's `decision` is written, nothing matches any more and the giver keeps an open commitment. The Stop gate names that as `handoff_incomplete`, so it never passes silently, and the giver ends it by recording its `result` or a new commitment on the subject. The other exception is a withdrawal (ADR-0696): `recordAgentMemory` with `withdrawal: true` accepts a `decision` whose text is exactly `Withdrawn: not a commitment.` over an open commitment whose current version Lervo captured from a turn (`turn_capture`), and refuses anything else with `agent_memory_withdrawal_refused`, including a withdrawal with no open commitment on the subject. `lervo agent commitment withdraw` writes it ([commitment waits](commitment-waits.md#withdrawing-a-commitment-captured-by-mistake)).

## Writing

Memory is written only once the repository's event writer selects schema 21. Below it, recording fails with `knowledge_store_inactive`, and nothing is written. From 21, every store event is written at 21. Each entry is a store version of its own: a Lervo-derived write (`origin: lervo`) on the local writer, so it never conflicts with an owner statement.

## Recording an entry

An agent records an entry itself, as bookkeeping it never asks the owner to do:

```text
lervo agent memory record --kind <result|decision|feedback|commitment> --subject <subject> (--text <text> | --stdin) [--evidence <ref>...] [--anchor <ref>...] [--closes-on <ref>...] [--waits-on <event>:<ref|agent-id>] [--path <glob>...] [--action <action>...] [--agent <agent-id>] [--conversation <wsp-id>] [--session <provider-session-id>] [--root <path>] [--json]
```

A reference is `commit:<sha>`, `pr:<n>` or `pr:<owner>/<repo>#<n>` with an optional `@<sha>`, `plan:<pli_…>`, `tag:<name>`, or `file:<path>`. A bare `pr:<n>` names the `origin` remote's GitHub repository. A `file:` reference takes the file's current content hash. Only an agent records its memory, as itself, from its own session. The agent is the one the hosted launch record of the command's provider session names, and `LERVO_AGENT_ID` must name the same agent. Every provider session variable the command's environment sets is looked up, because a provider started inside another inherits the outer session's variable; the session whose record names `LERVO_AGENT_ID` wins, then any whose record names an agent; a session without such a record, or whose `LERVO_AGENT_ID` names another agent, is refused with `agent_not_caller`. When the launch records are corrupt, oversized, or cannot be read, the command is refused with `launch_records_unreadable` rather than treated as a session without a record. `--agent` may only repeat the session's own agent, and a different one is refused with `agent_not_caller`. The owner's terminal has no launch record naming an agent and records none; owner feedback reaches an agent through intake (ADR-0693 decision 2). An agent the project has not registered is refused with `agent_not_registered`.

An entry the agent records itself rests on its own words and its checked evidence, and is written at once. The independent cross-check of ADR-0693 decision 2 applies to entries Lervo captures from a turn. A captured entry is written only after the check agrees; one the check cannot settle stays queued with its reason and is never written. So an entry stores no acceptance state. A commit is evidence only, never an anchor. `--waits-on` takes `ci_completed:pr:888`, `tag_published:tag:v0.78.0`, or `room_answered:agt_…`, and the wait begins when the command runs. The agent, the conversation, and the session digest come from that launch record and its session unless `--conversation` or `--session` names others; a session whose launch record names no agent, such as the owner's terminal, records nothing.

## Capture from a turn

Lervo also captures an agent's memory from its own turns, so the agent spends no effort on it.

- **Queue.** When an agent session's `Stop` settles a turn and the writer selects schema 21, the hook queues that turn under `.lervo/state/knowledge/agent-memory/queue/` as one private record. The record holds the agent, its conversation, the turn's transcript range, and the commits before and after the turn. The agent and its conversation come from the hosted launch record of the `Stop`'s provider session, never from the hook process's environment: the resident context server answers a `Stop` with its own environment, which may name whichever agent started it, or none. A session whose launch record names no agent, such as the owner's own terminal, queues nothing. When the launch records are corrupt, oversized, or cannot be read, the `Stop` queues nothing and counts the turn in a private record next to the queue (`unattributed.json`); while the records still do not read, `lervo application attention` shows one `agent_memory_unattributed` item with reason `launch_records_unreadable` that asks the owner to make them readable. The next hook that reads the records marks the record `recoveredAt` and keeps it, because the missed turns' memory is not recovered: the item turns informational, naming how many turns were not captured and how many hook answers carried no memory between `firstAt` and `recoveredAt`. The record is dropped 24 hours after the last hook that could not read the records, recovered or not, the same window as the commitment gate's `commitment_gate_unchecked` item (ADR-0696), so the two items, which stay separate, appear and clear together. A miss within those 24 hours adds to the same record. A queued turn waits until the resident has read it, however many wait and however long. A record that does not read is moved to `.lervo/state/knowledge/agent-memory/unreadable/` and counted as `setAside`; nothing unprocessed is deleted.
- **Reading the turn.** The knowledge resident reads each queued turn from its verified transcript range, oldest first, in at most four batches per cycle. A batch holds one agent's turns, at most 16 and about 96 KiB of text, and never mixes agents. A range that no longer verifies is removed and counted as `unreadable`; nothing is guessed from it. The prompt and the reply are sanitized and bounded before any provider sees them. Lervo also collects the turn's evidence: the commits in its range, and the pull requests, plan items, and tags it names.
- **Plan items.** A plan item the turn names that closed `done` during the turn becomes the agent's result on `plan/<id>`, without a provider call.
- **Proposals.** One governed no-capability call (`agent_memory_capture`) reads a batch and proposes at most four entries from each turn, each naming its turn by number. An entry that names no turn of the batch makes the answer invalid. Proposals are kept in the turn's private queue record until the cross-check has read them, because while agents work the host admits one background call per share interval ([ADR-0675](../../../decisions/knowledge/maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)). An agent whose oldest turn has kept proposals is read before any other agent. It reuses the agent's existing subjects, so a repeat merges. A commitment's proposal also names what it waits on, when the turn says so; the wait begins at the turn's `Stop`. Most turns propose none, and then nothing is written.
- **Cross-check.** A second, independent call (`agent_memory_cross_check`) reads the same turns and gives one verdict per proposal, judged against its own turn. Only a proposal it agrees with is written, as `origin: turn_capture` with the turn's work digest. It carries the turn's end as `turnEndedAt`. A proposal on a subject whose entry says something later than the turn did is not written, so a turn that waited long never replaces a newer entry; a captured entry is dated by its `turnEndedAt`, and any other by its `recordedAt`. Its evidence is then checked as above.
- **Holding a turn.** A turn waits with its reason in its queue record:
  - `provider_deferred` when the provider or capacity defers it. A deferral is not the turn's failure and never counts as an attempt.
  - `capture_failed`, `cross_check_failed`, `cross_check_unsettled`, or `evidence_unverified` when a step could not finish.

  A failed call counts for every turn of its batch, and each failure makes the turn's next batch smaller: at most 16 turns, then 4, then 1. So a turn that makes its batch fail is read alone before its third failure, and the others are not abandoned with it. While a turn waits for its own failure, its agent's newer turns wait too, so an agent's turns are always written in order. After three attempts for its own failure, the turn is moved to `.lervo/state/knowledge/agent-memory/abandoned/` and counted as `abandoned` in the cycle's result. It is never dropped silently.

- **Budget.** Both calls run under the same delegation, admission, provider pause, and per-cycle quantum as owner-turn capture, and their usage is measured under the `knowledge_worker` channel.

## Owner feedback to one agent

Owner-turn capture (ADR-0467) assesses the owner's messages in a conversation with the agent they address. When it classifies a turn as `correction_of_agent_behavior`, it also says in `agentFeedback` whether the correction is about that agent's own work (`this_agent`), every agent's (`all_agents`), or `unsure`. A `this_agent` correction becomes that agent's `feedback` entry, with `origin: owner_feedback` and the turn's prompt digest, instead of a repository rule, when all of these hold:

- the turn names the addressed agent: the owner typed it into a session that runs as that agent, by its launch record (`addressedAgentId` on the queued turn, part of its capture ID), so the agent turn before it is that agent's own. A turn delivered as a room envelope, from another agent or from Lervo, is never the owner's and is never addressed, and neither is any turn when the launch records cannot be read; a conversation capture that names its agent counts the same way, but no conversation runtime queues one yet;
- the writer selects schema 21;
- an independent no-capability check (`agent_feedback_cross_check`) agrees that the owner's turn corrects the preceding agent turn's own work, that the stored subject and text say what the owner said and nothing more, and that it is about that agent's conduct rather than a standing rule for every agent. Owner wording alone never skips it, because the stored text is not the rule text.

Anything else stays a rule. That covers `all_agents`, `unsure`, a malformed field, a disagreeing or failed check, and a store that cannot be written. A deferred check waits for a later cycle.

Each correction that becomes memory is named in the after-the-fact notice as `owner_feedback_to_agent_memory`. Once the entry is written the capture is settled, even if the notice cannot be written, so the same turn never also becomes a rule; the entry then shows only in `lervo agent memory show`. The notice's undo is `lervo agent memory promote <memory-id>`. It is meant for the owner's own terminal: a session that carries `LERVO_AGENT_ID` or whose launch record names an agent is refused with `owner_only`, and unreadable launch records refuse with `launch_records_unreadable`. That check is best effort, because a session with neither cannot be told from the owner's, so every `promote` is also named in the after-the-fact notice as `agent_memory_promoted`, with the provider session digest it ran from, before the capture is queued: if the notice cannot be written, nothing is queued. A turn Lervo delivered into an agent's session, another agent's envelope or the paused-exchange summary, is never addressed to the agent. It promotes only an entry with `origin: owner_feedback`; any other is refused with `memory_not_owner_feedback`, because an owner rule is only what the owner said. It queues the entry's text for owner-rule capture as the owner's own turn with no agent, so it is assessed as a rule for every agent and cross-checked like any other. Its output says that if capture finds no new rule in the text, no rule appears; the memory entry stays either way. The cycle's capture counts, which a closed event schema carries, count such a turn as assessed and in no other category.

## Effect and dormancy

- **Effect.** After each captured turn, the resident records `knowledge.memory.effect_recorded` for every entry whose text a delivery gave the turn's session between its prompt and its `Stop`. The record holds three outcomes:
  - the turn's checks from its verification steps: `passed` when every one passed, `failed` when any failed, `none` when none ran, and `unknown` when some ran without an outcome that says;
  - whether the turn received a correction on the entry's subject, from the feedback it captured;
  - whether the turn reverted a commit the entry rests on.

  Nothing changes on these records yet. An effect only makes a candidate for the independent cross-check. Dormancy by effect stays off until a like-for-like baseline exists: turns whose scope matched the entry but the budget cut it, and the same agent's earlier turns on that scope.

- **A reverted result.** Dormancy is decided from the base branch's state, not from what one turn's commits say. The base branch is the one `origin/HEAD` names, or a local `main`. In its 10-minute anchor step, the knowledge resident reads the commits the base branch gained since its last scan. For each with a revert line (`This reverts commit <id>`, or the abbreviated form of `git revert --reference`), it follows the chain: the commits that line names, the ones their own revert lines name, and so on. A `result` is considered only when every commit it rests on is an ancestor of the base tip, so unmerged work is left alone, and only when one of those reverts names one of its commits, directly or in its chain, so a refactor that happened to remove its lines is not taken for a revert. It is then checked against the tip, one commit at a time: a commit's own change (against its first parent) is `present` when it applies in reverse, `undone` when it applies forward instead, and unknown otherwise. A result whose commits are all `undone` gets a `dormant` version naming that revert (`revertCommit`), its commits (`revertedCommits`), and the time; a dormant one whose commits are all `present` again wakes. So a rebase or pull onto a branch that holds an old revert changes nothing, a squash that lists a revert and its own revert leaves the result awake, a chain of reverts of any length ends on what the tip holds, a partial revert leaves it awake, and `git revert -m 1` of the merge it rests on puts it to rest. A result that rests on no commit, only on a pull request or a tag, never goes dormant this way. Both are named in the after-the-fact notice, `agent_memory_dormant` or `agent_memory_awake`, each with `git revert <the naming revert>` as its undo. A notice that cannot be written is kept in `.lervo/state/knowledge/agent-memory/reverts.json` and written on the next scan; a Git step, a store write, or the scan itself that fails is recorded there and keeps the scan where it was, so it runs again, and never stops the anchor step after it. At most 200 results are checked per scan, newest first, and the number left out is recorded. A dormant entry is no longer delivered: not at session start, with an action, or on prompt recall. `show` and `lervo agent memory recall` still list it, marked `(dormant: revert <id> undid it)`, and `recall` loads none of its text. Recording its subject again replaces it. A turn's effect record still says whether that turn reverted a commit the entry rests on.

## Learning as a team

Every 6 hours, the knowledge resident looks for lessons that hold beyond one agent (ADR-0693 decision 8).

- **What can rise.** Only an awake `decision` or `feedback` entry with no anchors, not held against canon and not already risen. A `result`, a `commitment`, and an entry tied to one event never rise.
- **To the role.** Only the team's active agents count: Lervo's own maintenance agents and retired agents never make a lesson the team's. For each role, two governed no-capability calls run over at most 16 of its agents' newest lessons:
  - `agent_memory_rise` proposes groups of lessons from at least two agents that state one general lesson.
  - `agent_memory_rise_check`, an independent check, gives one verdict per group.

  A group the check agrees with, whose members come from different turns and cite no evidence in common, becomes one `role` entry; two entries citing the same pull request describe one event, not a lesson. Evidence compares by what it points at: a commit by its full ID, so a short and a full ID of one commit are the same event, and a file never makes two lessons one. The independent check also sees the lessons the level already holds, every retired and held one first and then the newest awake ones, up to 64; a group that restates one of them, whatever its subject, is refused as `duplicate` and named in the notice as `agent_memory_rise_refused`, so a lesson the owner retired never comes back under another name. A group whose text is exactly that of a retired or held lesson is refused without the model's word for it. A commit Git cannot resolve keeps its short form, and a short form that is a prefix of another counts as the same event. The lessons of a refused group, whether a duplicate, a group the check declined, or one that failed the independence rule, are not proposed again until one of them changes (`.lervo/state/knowledge/agent-memory/rise-refused.json`). That record and the offers are pruned against the store's items, not the entries read, so an item whose content did not read once keeps its records. A rise is never written onto a lesson already on that item, whatever its state, so it never rewrites a lesson, revives one the owner retired, or releases one canon holds back. Its item derives from the role and the subject, its text is the shared lesson, its scope is the members' scope, and it carries `origin: rise`.

- **To the repository.** Role lessons of at least two roles rise the same way to one `repository` entry.
- **Notice and undo.** Each rise is a versioned write named in the after-the-fact notice as `agent_memory_rose`. Its undo is `lervo agent memory retire <memory-id>`. The entries it rose from are not changed, so retiring it leaves them as they were. Nothing waits for the owner.
- **Reach.** A `role` entry reaches the sessions of every agent of that role, and a `repository` entry every agent's. Each still arrives non-canonical, marked `(lesson of every <role> agent)` or `(lesson of the whole team)`. It is checked against canon like any decision, and never carries `required` weight. Handoff shows only agents' own entries.
- **Growth.** Offers need no provider call, so they are made even when a rise deferred. A `repository` lesson still awake 14 days after it rose, and that the check against canon settled as consistent, is offered once per version in the notice, which names that check; an unsettled lesson waits. The offers made are kept in `.lervo/state/knowledge/agent-memory/offers.json`, not left to the notice journal's window:
  - an `instruction` as `agent_memory_rule_offer`, which the owner accepts with `lervo agent memory promote <memory-id>`;
  - a `procedure` as `agent_memory_skill_candidate`.

  Either is declined with `lervo agent memory retire`. A lesson becomes an owner rule only when the owner states it or runs `promote`.

- **Retire.** `lervo agent memory retire <memory-id>` gives any entry a `dormant` version with the reason `retired`. A dormant entry is no longer delivered, and recording its subject again brings it back. Its notice is written before the entry is retired; its undo says no command restores a retired team lesson yet, and an agent's own entry wakes when its agent records the subject again. `retire` and `promote` are the owner's acts alone: a session that carries `LERVO_AGENT_ID` or whose launch record names an agent is refused with `owner_only`. `promote` takes the owner's routed correction, or a team lesson only as the version Lervo offered as a rule, awake and not held; anything else, an agent's own entry included, is refused with `memory_not_owner_feedback`. The owner-terminal check is best effort, so every `retire` is also named in the after-the-fact notice as `agent_memory_retired`, with the provider session it ran from.

## Results Lervo observes

A commitment's `closesOn` anchors are checked at most every 10 minutes through the shared anchor check (Lervo ADE rooms, "Turns that waited, and anchors that moved"). A merged pull request, a `done` plan item, or a tag that exists closes it. The commitment then becomes a `result` on the same subject, with that anchor as its evidence and `origin: observed`. An anchor the check could not finish closes nothing. A result whose evidence check fails leaves the commitment open.

## Delivery

Only an agent's session receives memory, and only its own agent's entries. The agent and its conversation come from the hosted launch record of the hook's provider session, never from the hook process's environment: the resident context server answers prompts and `Stop` with its own environment, which may name whichever agent started it, or none. A session whose launch record names no agent, such as the owner's own terminal, receives none. When the launch records are corrupt, oversized, or cannot be read, the session start, action, or prompt delivers no memory and no agent's rules, and counts the hook in the same `unattributed.json` record, so the `agent_memory_unattributed` item names it. Memory rides on the same hooks and records as owner rules ([delivery](delivery.md)). Every line says it is non-canonical, and none is delivered before the writer selects schema 21.

- **Session start.** Subject lines only, never text, under "Your memory (non-canonical, …)". Actionable commitments come first, then waiting ones. Each line names its wait, as `(waiting on ci_completed PR #888)`, or `(waiting on …, unchecked: <reason>)` when no check settled it. Until event resume checks waits (ADR-0696 part 2), every wait shows `unchecked: no event check yet`. Next come then entries from the session's own conversation (`LERVO_CONVERSATION_ID`), then the newest. The lines take at most 500 characters, five lines' worth, and never more than what the rules leave of the 2,000-character start budget. Lines that do not fit are recorded as omitted with `character_limit`.
- **Before a read or action.** An entry's text arrives with the first read or write of a path its scope covers, or before an action it names, once per session, within the per-action budget that rules leave. A deny reason carries rules only, so memory rides on the next allowed call. An unscoped entry never rides on an action; it arrives by recall.
- **On a prompt.** By structure only, never by keyword, every prompt of an agent session recalls at most three entries it has not received:
  - entries holding a pull request, a plan item (or a unique prefix of one), or a tag the prompt names, as Lervo ADE rooms find anchors;
  - entries resting on a commit the prompt names by seven or more hex digits;
  - entries anchored to a path the prompt names;
  - entries whose subject the prompt names as a whole token.

  A prompt that only shares a word with an entry recalls nothing.

- **Handoff.** When a prompt names an anchor or a subject that other agents' entries hold, the session also gets those entries' subject lines with their agent, origin, and conversation, once per session and at most three. From then on the session reads those entries as handed over: their text arrives as for its own entries, on a matching read, write, or action and on prompt recall, once per session, marked `(handed over: <agent>'s)`. Session start still lists only the agent's own entries. A mention or an assignment reaches the agent as a prompt, so the trigger is any prompt that names the anchor or subject, which is broader than a hand-over alone; the line names whose entry it is, so the agent can tell.
- **Against canon.** Canon wins over memory. The knowledge resident checks each `decision` and `feedback` entry against the active owner rules in force, two per cycle, through a governed no-capability call (`agent_memory_canon_check`). The call sees the entry and the rules, at most 24,000 characters of whole rules. An entry a rule decides differently gets a new version with `heldAgainstCanon` (the rule IDs, the rule-set digest, and the time):
  - Its text reaches no one; a read, action, or prompt it matches records it as omitted with `against_canon`.
  - Its own agent sees it first at session start, marked `(held: owner rule … decides differently; supersede it)`.
  - Recording the subject again with new text replaces it, and that version is checked on its own; a rule change checks it again, which can release it.

  - `show <subject>` prints it under `Held`, naming the rules, so its agent can supersede it; `show` lists it with `(held)`. `recall` withholds the text of every version of a held item, of any version that itself carries a hold, and of any version of that item with the same text as a held one, since the version before a hold has the same text, names it, and records it as omitted with `against_canon`. `--json` output gives a held item's text as `null` with `withheld: against_canon`.

  A check that could not finish is never passed. The call failing or its response not reading records `check_failed`; rules in force past the 24,000-character cap make a `consistent` verdict settle nothing and record `rules_over_cap`, and so does an owner rule that cannot be read, recorded as `rules_unreadable`; a contradiction still holds. While a rule cannot be read, the record of checks is not pruned, since the rule-set digest it would prune by may not be the real one. A recorded failure is retried after 10 minutes, doubling up to a day, so it never takes the checks of other entries. A verdict counts as settled only once the hold or release it asks for is written, or a newer version superseded the checked one; a refused write records `check_failed`. The record of checks (`.lervo/state/knowledge/agent-memory/canon-checks.json`) keeps only the keys of current entries under the current rule set, and has its own reader; a record that exists but cannot be read marks every entry `state_unreadable` until the next check rewrites it, and is never taken for an empty one. Until a check settles it, the entry is delivered, and shown by `show` and `recall`, marked `(unchecked against owner rules: <reason>)`, with `not_checked_yet` before its first check and `rules_unreadable` when delivery could not read the rules. A hold is written only onto the version that was checked: an agent's newer version is checked on its own and never overwritten. Recording the same text again keeps a hold; only a check sets or releases it. Each entry is checked once per rule set.

- **Stale marks.** Before delivery, each anchor's state is read:
  - A file's content hash and a plan item's state are read fresh, because both are local.
  - A pull request and a tag need the forge or the remote, which no hook waits on. The knowledge resident checks them every 10 minutes through the shared anchor check, along with commitments' closes, and delivery uses that answer for 30 minutes.

  An anchor that moved or closed marks the entry stale, with the current state beside it, such as `(stale: PR #888 merged)` or `head now <sha>`. An anchor whose check did not finish, or is older than 30 minutes, is `unknown`, never `current`.

- **Records.** Each delivery is recorded as `knowledge.delivery.recorded` with `selectedMemoryIds`, `loadedMemory` (each as `subject` or `text`, with its anchors' state), and `omittedMemory`. A delivery that chose only memory has empty rule lists. Memory text never enters an event.

## Measurement

Memory is measured as owner rules are ([delivery](delivery.md)):

- **Observed.** After a turn, the observer reads the provider transcript from where each delivery was made. A memory entry is observed when what was delivered, its subject line or its text, appears in context the model received, and its content has not changed since. The result is `knowledge.delivery.observed` with `observedMemoryIds` and `unknownMemoryIds`. Prompt deliveries are observed the same way.
- **Used.** `lervo knowledge ack --applied-memory <memory-id|subject>` names the entries an agent applied (`appliedMemoryIds`); a subject names the agent's own entry on it, since delivered lines show subjects, not IDs. An entry is used only in a session whose acknowledgement names it. Only an acknowledgement that names memory counts for memory: a session that acknowledged rules alone leaves its loaded memory unacknowledged, so `usage` reports it as unknown, never as used none.
- **Usage.** `lervo agent memory usage [--json]` reports, per agent and per `<agent>/<subject>`, the sessions shown the subject line, the text loads, the uses, and the used share. The share is unknown until acknowledgements exist.

All three need writer 21; memory IDs and states only, never text, enter an event.

## Show and recall

```text
lervo agent memory show [<subject>] [--agent <agent-id>] [--root <path>] [--json]
lervo agent memory usage [--root <path>] [--json]
lervo agent memory promote <memory-id> [--root <path>] [--json]
lervo agent memory retire <memory-id> [--root <path>] [--json]
lervo agent memory recall <query> [--conversation <wsp-id>] [--agent <agent-id>] [--session <provider-session-id>] [--root <path>] [--json]
```

`show` lists the agent's subject lines, or one subject's text with its source. `recall` searches every version the agent wrote, earlier ones a later entry replaced included, by the words of the query in subject and text. Both resolve the caller as `record` does: the agent the launch record of the command's provider session names, which `LERVO_AGENT_ID` must also name, else `agent_not_caller`; `--agent` may only repeat that agent, and unreadable launch records refuse with `launch_records_unreadable`. Recall is scoped to the asking agent, and to one conversation when named. It returns at most five entries, newest first among equal matches, each marked current or replaced and naming its origin, conversation, turn, and time. What it returned is recorded as a `recall` delivery under the session the caller's launch record names, unless `--session` names another.

## Not yet

These parts of ADR-0693 decision 3 and 4 are not implemented yet:

- checking entries against accepted decision records as well as owner rules;
- rising when two other agents of a role applied an entry, because agents rarely acknowledge memory by ID;
- handing a skill candidate to skill learning (ADR-0543); the notice names it;
- recall when semantic grounding classifies a prompt as asking about earlier work, because the terminal prompt hook runs no grounding stage;
- reading effect records from where the last turn left off: each settled turn still pages the delivery records from the start of the store, so the cost grows with the store's age;
