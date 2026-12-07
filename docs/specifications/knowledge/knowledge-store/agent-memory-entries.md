# Agent memory entries

Status: `active`
As of: 2026-12-01

This page holds the stored form of an agent's memory for [ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md), how it is captured and delivered, and the commands an agent records, shows, and recalls it with. [Agent memory](agent-memory.md) sets the directions; capture, delivery, and recall build on what this page defines.

## The item

An entry is the content of an `agent_memory` item in the project's knowledge store. Its item ID is `memory_` and the first 24 hex digits of the sha256 of the agent ID and the subject. One agent's entries on one subject are therefore one item: a later entry is a new version of it. It merges, never adds, and the earlier version stays in history. Recording the same entry again, apart from its record time, changes nothing.

The content is canonical JSON in CAS. Events carry only the item ID and its content hash, never the text ([events](events.md)).

| Field           | Meaning                                                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`.                                                                                                                                                                                                                               |
| `agentId`       | The agent whose memory it is.                                                                                                                                                                                                      |
| `workspaceId`   | The conversation it came from, or `null`.                                                                                                                                                                                          |
| `subject`       | A short lowercase key, such as `knowledge-store/schema-21`: 1 to 80 characters of `a-z`, `0-9`, `.`, `_`, `/`, and `-`.                                                                                                            |
| `kind`          | `result`, `decision`, `feedback` (a correction the agent received), or `commitment`.                                                                                                                                               |
| `text`          | Trimmed, 1 to 600 characters.                                                                                                                                                                                                      |
| `scope`         | `paths` (repository-relative globs, as rules use) and `actions` (`edit`, `commit`, `push`, `merge`, `claim`); empty is unscoped.                                                                                                   |
| `source`        | `origin` (`agent_record`, `turn_capture`, or `observed`), the `sessionDigest` (the sha256 of the provider session ID alone, as the store's delivery events name a session) and the turn's `workDigest` when known, and `evidence`. |
| `anchors`       | The live state the entry is about, in the anchor shape of [Lervo ADE rooms](../../execution/product-surfaces/ade-rooms.md): a pull request with an optional commit, a plan item, a tag, or a file and its sha256.                  |
| `closesOn`      | For a commitment only: the plan item or tag that closes it.                                                                                                                                                                        |
| `waitsOn`       | For a commitment only, or `null`: the event it waits on ([commitments](#commitments)).                                                                                                                                             |
| `rise`          | For a risen lesson: its role (`null` at `repository`), the entries it rose from, its shape (`procedure`, `instruction`, or `fact`), and when it rose ([learning as a team](#learning-as-a-team)).                                  |
| `level`         | `agent` when written; `role` or `repository` for a lesson that rose.                                                                                                                                                               |
| `subjectFrom`   | `paths` when Lervo named the subject from the entry's paths; absent when the agent named it ([who named the subject](#who-named-the-subject)).                                                                                     |
| `recordedAt`    | When it was recorded.                                                                                                                                                                                                              |

Each list holds at most 16 items.

## Commitments

From event schema 22 no commitment is recorded: recording one is refused with `agent_memory_commitment_retired`, because work is a [work record](../work-records.md). What follows is what a stored one means.

A commitment is the agent's open work. It names what closes it in `closesOn`, and what it waits on in `waitsOn`. It waits only for a teammate's answer, `room_answered`, naming the awaited agent (`fromAgentId`) and, when known, the conversation, with no anchor.

`since` is when the wait began: when `record --waits-on` ran, or when the turn an earlier capture read started, and nothing ends it now. Entries recorded by CLI 0.80.0 may name `ci_completed`, `review_commented`, `pr_merged`, `pr_closed` with a pull request anchor, or `tag_published` with a tag anchor. They still read, and Lervo no longer watches them ([commitment waits](commitment-waits.md#a-wait-lervo-no-longer-watches)).

An agent does its own work with [work records](../work-records.md). Commitments are stored entries until they move there.

## Evidence

Evidence is a commit, a plan item, a tag, or a file and its sha256. Lervo checks every piece before it writes, and never takes an agent's word for a result:

- A **commit** must exist in the checkout, and a **tag** must point at a commit.
- A **plan item** must exist in the plan ledger. For a result it must be `done`.
- A **pull request** is no evidence, and is refused when an entry is recorded ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). An entry that already names one keeps it as text, not checked, also through a rewrite.
- A **file** must have the named content hash. A file supports a decision or feedback but never proves a result.

A result must name at least one commit, tag, or plan item. Named evidence that does not exist refuses the entry with `agent_memory_evidence_missing`. A check that could not finish refuses it with `agent_memory_evidence_unverified` and its reason. Nothing is written in either case, and nothing is passed unchecked.

## Open commitments

A commitment ends only by its result on the same subject, a newer commitment, or its own `closesOn`. A `decision` or `feedback` entry on the subject of an open commitment is refused with `agent_memory_commitment_open`, so it never ends the commitment with nothing fulfilled. It goes on another subject.

## Writing

Memory is written only once the repository's event writer selects schema 21. Below it, recording fails with `knowledge_store_inactive`, and nothing is written. From 21, every store event is written at 21. Each entry is a store version of its own: a Lervo-derived write (`origin: lervo`) on the local writer, so it never conflicts with an owner statement.

## Who named the subject

`subjectFrom` records who named an item's subject, so a lesson joins by its paths only a subject Lervo named from paths ([capture](agent-memory-capture.md#the-agents-own-entries), #1381). Only `--learned` writes it, as `paths`, when it names a new subject from the paths ([capture](agent-memory-capture.md#the-agents-own-entries) says how). A subject the agent named, with `--learned-subject`, `--learned-new-subject`, or `lervo agent memory record --subject`, has no field.

- **It belongs to the item, not to a write.** `recordAgentMemory` keeps the value the item was created with on every later version, the text of a write whose base moved included. A writer's value counts only for a new item, so a later write can neither take it away nor turn a topic the agent named into one paths can join. A write that differs only in the field changes nothing.
- **Privacy.** It holds no text: only `paths`, judged from the entry's own repository-relative paths, inside the entry's content-addressed bytes.
- **Failure meaning.** Any other value makes the entry malformed, so it is refused before any write, like every other field.

Items written before the field do not say who named them. Once per checkout, the knowledge resident's memory cycle judges each agent-level item without the field from the first version of its current life, after its last removal. Lervo named that version's subject when it was the agent's own record (`origin: agent_record`) and its subject is the common directory of its paths, or the first path's directory when they share none: the name `--learned` gave before pli_cb221ec2. Since then it counts only directories a subject key spells, but the old name is the one these items carry. A pathless record names `.`, which no subject is. Each such item gets `subjectFrom: paths` on its current content, and nothing else changes; all of them are one store version. The state file `subject-origins.json` under `.lervo/state/knowledge/agent-memory/` keeps when it ran, how many items changed, and the version, so it never runs twice in one checkout. The `agent_memory_subject_origins` effect notice names the items, the count, and the version; each item's content before that version is its previous version, so the change is undone by writing it again. A notice the journal refuses is kept in the state file and sent by a later cycle.

The backfill writes nothing when an item changed after it read the store; the version is refused as a whole and the next cycle judges again. A backfill that fails is reported in the cycle's `subjectOriginsFailure` and runs again next cycle. Until it runs, a lesson by its paths alone on such a subject is refused with the command that names it, never joined. On the live store on 2026-12-07, 90 agent-record items had a subject Lervo named from their paths and 100 had a subject the agent named.

## Recording an entry

An agent records an entry itself, as bookkeeping it never asks the owner to do:

```text
lervo agent memory record --kind <result|decision|feedback|commitment> --subject <subject> (--text <text> | --stdin) [--evidence <ref>...] [--anchor <ref>...] [--closes-on <ref>...] [--waits-on room_answered:<agent-id>] [--path <glob>...] [--action <action>...] [--agent <agent-id>] [--conversation <wsp-id>] [--session <provider-session-id>] [--root <path>] [--json]
```

A reference is `commit:<sha>`, `pr:<n>` or `pr:<owner>/<repo>#<n>` with an optional `@<sha>`, `plan:<pli_…>`, `tag:<name>`, or `file:<path>`. A bare `pr:<n>` names the `origin` remote's GitHub repository. A `file:` reference takes the file's current content hash. Only an agent records its memory, as itself, from its own session. The agent is the one the hosted launch record of the command's provider session names, and `LERVO_AGENT_ID` must name the same agent. Every provider session variable the command's environment sets is looked up, because a provider started inside another inherits the outer session's variable; the session whose record names `LERVO_AGENT_ID` wins, then any whose record names an agent; a session without such a record, or whose `LERVO_AGENT_ID` names another agent, is refused with `agent_not_caller`. When the launch records are corrupt, oversized, or cannot be read, the command is refused with `launch_records_unreadable` rather than treated as a session without a record. `--agent` may only repeat the session's own agent, and a different one is refused with `agent_not_caller`. The owner's terminal has no launch record naming an agent and records none; owner feedback reaches an agent through intake (ADR-0693 decision 2). An agent the project has not registered is refused with `agent_not_registered`.

An entry the agent records itself rests on its own words and its checked evidence, and is written at once. No AI writes an entry from a turn ([ADR-0701](../../../decisions/knowledge/store/0701-take-agent-memory-from-work-records-not-from-reading-turns.md)), so no entry waits for a cross-check, and an entry stores no acceptance state. Entries written before ADR-0701 with `origin: turn_capture` stay readable. A commit is evidence only, never an anchor. `--waits-on` takes `room_answered:agt_…`, and the wait begins when the command runs. The agent, the conversation, and the session digest come from that launch record and its session unless `--conversation` or `--session` names others; a session whose launch record names no agent, such as the owner's terminal, records nothing.

## Memory from work records

No AI reads an agent's turn for memory ([ADR-0701](../../../decisions/knowledge/store/0701-take-agent-memory-from-work-records-not-from-reading-turns.md)). The command that changes a work record or closes a plan item writes the entry its change makes, with no AI call, as `origin: observed`. Its text is built only from the record's own fields, never from a turn's words, and its evidence is checked as above. The change is made first: an entry that cannot be written never undoes it, and the command says why on stderr (`Lervo kept no agent memory of this change (<reason>)`).

| Change                                                              | Entry                                                                                                                                                     |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lervo work done --commit` with no verdict                          | The worker's `result` on `plan/<id>`: the work's title and finished-when condition, with the commit as evidence.                                          |
| `lervo work done --problem`                                         | `feedback` for the reviewed work's worker on `review/<id>`: the reviewer, the commit, and the work's title. The verdict's words stay in the conversation. |
| `lervo plan done` in an agent's session                             | That agent's `result` on `plan/<id>`: the item's title and close reason, with the plan item and its commits and release tags as evidence.                 |
| `lervo plan cancel` or `lervo plan supersede` in an agent's session | That agent's `decision` on `plan/<id>`: the item's title and the reason given.                                                                            |

Nothing else writes an entry:

- An approval, with or without `--commit`, because the reviewer did not do that work.
- Work sent back without a commit, because a result needs evidence.
- A close of a work record, whether its own change writes it, such as an accepted result or a dropped work, or an agent closes it with `lervo plan`, because the work's `done` already wrote the result and the agent that closes it did not do the work.
- A plan close outside an agent's session, which names no one.
- An answered `lervo work ask`, whose record holds no answer. An agent that took a decision from an answer records it with `lervo agent memory record`.

## The turn queue

When an agent session's `Stop` settles a turn and the writer selects schema 21, the hook queues that turn under `.lervo/state/knowledge/agent-memory/queue/` as one private record. The record holds the agent, its conversation, the turn's transcript range, and the commits before and after the turn. The agent and its conversation come from the hosted launch record of the `Stop`'s provider session, never from the hook process's environment: the resident context server answers a `Stop` with its own environment, which may name whichever agent started it, or none. A session whose launch record names no agent, such as the owner's own terminal, queues nothing. When the launch records are corrupt, oversized, or cannot be read, the `Stop` queues nothing and counts the turn in a private record next to the queue (`unattributed.json`); while the records still do not read, `lervo application attention` shows one `agent_memory_unattributed` item with reason `launch_records_unreadable` that asks the owner to make them readable. The next hook that reads the records marks the record `recoveredAt` and keeps it, because the missed turns' memory is not recovered: the item turns informational, naming how many turns were not captured and how many hook answers carried no memory between `firstAt` and `recoveredAt`. The record is dropped 24 hours after the last hook that could not read the records, recovered or not, the same window as the commitment gate's `commitment_gate_unchecked` item (ADR-0696), so the two items, which stay separate, appear and clear together. A miss within those 24 hours adds to the same record. The queue holds at most 64 turns for a day.

The knowledge resident reads every queued turn in its next cycle, from its verified transcript range, for its effect records and nothing else: its verification steps and its own reverts. These reads make no call, so the queue never waits for the background share (ADR-0675). A range that no longer verifies is removed and counted as `unreadable`; nothing is guessed from it. The turn's words are not kept.

## Owner feedback to one agent

Owner-turn capture (ADR-0467) assesses the owner's messages in a conversation with the agent they address. When it classifies a turn as `correction_of_agent_behavior`, it also says in `agentFeedback` whether the correction is about that agent's own work (`this_agent`), every agent's (`all_agents`), or `unsure`. A `this_agent` correction becomes that agent's `feedback` entry, with `origin: owner_feedback` and the turn's prompt digest, instead of a repository rule, when all of these hold:

- the turn names the addressed agent: the owner typed it into a session that runs as that agent, by its launch record (`addressedAgentId` on the queued turn, part of its capture ID), so the agent turn before it is that agent's own. A turn delivered as a room envelope, from another agent or from Lervo, is never the owner's and is never addressed, and neither is any turn when the launch records cannot be read; a conversation capture that names its agent counts the same way, but no conversation runtime queues one yet;
- the writer selects schema 21;
- an independent no-capability check (`agent_feedback_cross_check`) agrees that the owner's turn corrects the preceding agent turn's own work, that the stored subject and text say what the owner said and nothing more, and that it is about that agent's conduct rather than a standing rule for every agent. Owner wording alone never skips it, because the stored text is not the rule text.

Anything else stays a rule. That covers `all_agents`, `unsure`, a malformed field, a disagreeing or failed check, and a store that cannot be written. A deferred check waits for a later cycle.

Each correction that becomes memory is named in the after-the-fact notice as `owner_feedback_to_agent_memory`. Once the entry is written the capture is settled, even if the notice cannot be written, so the same turn never also becomes a rule; the entry then shows only in `lervo agent memory show`. The notice's undo is `lervo agent memory promote <memory-id>`. It is meant for the owner's own terminal: a session that carries `LERVO_AGENT_ID` or whose launch record names an agent is refused with `owner_only`, and unreadable launch records refuse with `launch_records_unreadable`. That check is best effort, because a session with neither cannot be told from the owner's, so every `promote` is also named in the after-the-fact notice as `agent_memory_promoted`, with the provider session digest it ran from, before the capture is queued: if the notice cannot be written, nothing is queued. A turn Lervo delivered into an agent's session, another agent's envelope or the paused-exchange summary, is never addressed to the agent. It promotes only an entry with `origin: owner_feedback`, because an owner rule is only what the owner said. An agent's own entry is refused with `memory_not_owner_feedback`, and a team lesson with `memory_not_owner_words`. The entry's text is a check's wording, so it is never queued. Promote finds the owner's message the entry came from, by its `workDigest`, among the [owner's kept turns](../instruction-capture/runtime.md#queue-and-state): messages the owner sent in the app in the last seven days. That message is queued for owner-rule capture with the reply it answered and no agent, as a retained record the owner's words verify. It is assessed as a rule for every agent and cross-checked like any other. When the message is not kept, promote is refused with `memory_not_owner_words` and asks the owner to say the rule again in the app. A refusal writes no notice and queues nothing. Its output says that if capture finds no new rule in the text, no rule appears; the memory entry stays either way. The cycle's capture counts, which a closed event schema carries, count such a turn as assessed and in no other category.

## Effect and dormancy

- **Effect.** After each queued turn is read, the resident records `knowledge.memory.effect_recorded` for every entry whose text a delivery gave the turn's session between its prompt and its `Stop`. The record holds three outcomes:
  - the turn's checks from its verification steps: `passed` when every one passed, `failed` when any failed, `none` when none ran, and `unknown` when some ran without an outcome that says;
  - whether the work the entry is about was found wanting: its agent holds `feedback` anchored to the same plan item, recorded after the entry and before the turn ended, which a reviewer's `problem` verdict writes;
  - whether the turn reverted a commit the entry rests on.

  Nothing changes on these records yet. An effect only makes a candidate for the independent cross-check. Dormancy by effect stays off until a like-for-like baseline exists: turns whose scope matched the entry but the budget cut it, and the same agent's earlier turns on that scope.

- **A reverted result.** Dormancy is decided from the base branch's state, not from what one turn's commits say. The base branch is the one `origin/HEAD` names, or a local `main`. In its 10-minute anchor step, the knowledge resident reads the commits the base branch gained since its last scan. For each with a revert line (`This reverts commit <id>`, or the abbreviated form of `git revert --reference`), it follows the chain: the commits that line names, the ones their own revert lines name, and so on. A `result` is considered only when every commit it rests on is an ancestor of the base tip, so unmerged work is left alone, and only when one of those reverts names one of its commits, directly or in its chain, so a refactor that happened to remove its lines is not taken for a revert. It is then checked against the tip, one commit at a time: a commit's own change (against its first parent) is `present` when it applies in reverse, `undone` when it applies forward instead, and unknown otherwise. A result whose commits are all `undone` gets a `dormant` version naming that revert (`revertCommit`), its commits (`revertedCommits`), and the time; a dormant one whose commits are all `present` again wakes. So a rebase or pull onto a branch that holds an old revert changes nothing, a squash that lists a revert and its own revert leaves the result awake, a chain of reverts of any length ends on what the tip holds, a partial revert leaves it awake, and `git revert -m 1` of the merge it rests on puts it to rest. A result that rests on no commit, only on a pull request or a tag, never goes dormant this way. Both are named in the after-the-fact notice, `agent_memory_dormant` or `agent_memory_awake`, each with `git revert <the naming revert>` as its undo. A notice that cannot be written is kept in `.lervo/state/knowledge/agent-memory/reverts.json` and written on the next scan; a Git step, a store write, or the scan itself that fails is recorded there and keeps the scan where it was, so it runs again, and never stops the anchor step after it. At most 200 results are checked per scan, newest first, and the number left out is recorded. A dormant entry is no longer delivered: not at session start, with an action, or on prompt recall. `show` and `lervo agent memory recall` still list it, marked `(dormant: a revert (<id>) undid the commit it rests on)`, and `recall` loads none of its text. Recording its subject again replaces it. A turn's effect record still says whether that turn reverted a comm- **Gone paths (ADR-0726 decision 4).** In the same step, each time the base branch's tip moved, an entry whose every scope path matches no file of the tip (`git ls-tree`) gets a `dormant` version with the reason `paths_gone`, the paths, and the time. A path counts as gone only when the base branch's history touched it (`git log -1 <tip> -- <path>`), so a file that so far lives only on an unmerged branch never puts an entry to rest. A `paths_gone` entry wakes when the tip holds one of its paths again. A commitment and an entry without paths are left alone. The scan keeps its tip and unwritten notices in `paths-gone.json`; a write that lost to another version keeps the old tip, so it reads again.
- **Unused text (ADR-0726 decision 4).** An entry whose text reached 10 separate sessions since its current version (`knowledge.delivery.recorded` with a `text` load, at or after its `recordedAt`), none of which named it with `--applied-memory`, gets a `dormant` version with the reason `unused` and the session count. Subject lines do not count. The count is read from the store's events where the last scan stopped and kept in `unused.json`, at most 10 16-character session keys per delivered entry; a new version starts again. A held entry, a dormant one, and a commitment are not counted.
- **Superseded.** `lervo agent memory record --supersedes <memory-id>` names the agent's own live entry, on another subject, that the new entry reverses. It is checked before anything is written; after the new entry is recorded and shown, the earlier one gets a `dormant` version with the reason `superseded` and the new entry's memory ID. When another write landed on the earlier one meanwhile, it is read again and the rest written on it, up to three times. The command always reports the new entry, and then says whether the earlier one now rests, was put to rest by something else, or kept changing and needs `--supersedes` again.
- Each of these is named in the after-the-fact notice as `agent_memory_dormant` or `agent_memory_awake`, and each is undone by the agent recording the subject again. Age alone puts nothing to rest.

it the entry rests on.

- **Growth is named (ADR-0726 decision 4, amended).** In the same step, each agent's live entries and their bytes are kept per week, Monday to Monday, in `growth.json`. An agent whose bytes grew in four back-to-back weeks is named once that week in the after-the-fact notice `agent_memory_growing`. `growth.json` keeps its three largest subjects, each with why it neither merged (other live subjects sharing its directories), was superseded (no later entry names it), nor retired (its paths still on the base branch, and how many sessions its text reached without use). The notice's reason is at most 400 characters. It names the agent's live entries and bytes, then as many of those subjects as fit whole, largest first, each with the same reasons in brief (`4 near, unsuperseded, paths held, 0/10 unused`), and counts the rest as `N more in growth.json`; no subject is cut. A week is told only once the notice journal, read back, holds its notice. A write that fails, or one a concurrent writer replaced, leaves the week untold, with `notice_write_failed` or `notice_not_kept` in `growth.json`'s `unsent`, and the next anchor step tries again. This release opens no work for it, since work Lervo requests needs every reader to know the `lervo` party first ([work records](../work-records.md)). The next release opens that work with Lervo as requester, for the maintaining agent whose finished work last changed the failing way out, and Lervo closes it once a later week does not grow; with no such agent, the notice stays the only record.
- **Growth.** Offers need no provider call, so they are made even when a rise deferred. A `repository` lesson still awake 14 days after it rose, and that the check against canon settled as consistent, is offered once per version in the notice, which names that check; an unsettled lesson waits. The offers made are kept in `.lervo/state/knowledge/agent-memory/offers.json`, not left to the notice journal's window:
  - an `instruction` as `agent_memory_rule_offer`, which the owner accepts by saying it in the app in their own words;
  - a `procedure` as `agent_memory_skill_candidate`.

  Either is declined with `lervo agent memory retire`. A lesson becomes an owner rule only when the owner states it: it is the agents' words, so `promote` refuses it.

- **Retire.** `lervo agent memory retire <memory-id>` gives any entry a `dormant` version with the reason `retired`. A dormant entry is no longer delivered, and recording its subject again brings it back. Its notice is written before the entry is retired; its undo says no command restores a retired team lesson yet, and an agent's own entry wakes when its agent records the subject again. `retire` and `promote` are the owner's acts alone: a session that carries `LERVO_AGENT_ID` or whose launch record names an agent is refused with `owner_only`. `promote` takes only the owner's routed correction whose message is still kept; an agent's own entry is refused with `memory_not_owner_feedback`, and a team lesson with `memory_not_owner_words`. The owner-terminal check is best effort, so every `retire` is also named in the after-the-fact notice as `agent_memory_retired`, with the provider session it ran from.

## Results Lervo observes

A plan item a turn names that closed `done` during it becomes the agent's result on `plan/<id>`, with `origin: observed`. Nothing closes a commitment by its `closesOn` any more: an old one ends as a [work record](../work-records.md) or by its agent's own `result` ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)).

## Delivery

Only an agent's session receives memory, and only its own agent's entries. The agent and its conversation come from the hosted launch record of the hook's provider session, never from the hook process's environment: the resident context server answers prompts and `Stop` with its own environment, which may name whichever agent started it, or none. A session whose launch record names no agent, such as the owner's own terminal, receives none. When the launch records are corrupt, oversized, or cannot be read, the session start, action, or prompt delivers no memory and no agent's rules, and counts the hook in the same `unattributed.json` record, so the `agent_memory_unattributed` item names it. Memory rides on the same hooks and records as owner rules ([delivery](delivery.md)). Every line says it is non-canonical, and none is delivered before the writer selects schema 21.

- **Session start (ADR-0726 decision 2).** The entries' text, under "Your memory (non-canonical, …)". Each line is `- <kind> <subject> (<marks>): <text> [<memory ID>]`, and the block ends with how to count one as used: `lervo knowledge ack --applied-memory <memory-id>`. An entry canon holds back comes first, as its subject line alone with its held mark and memory ID, so its agent supersedes it; its text reaches no one. Actionable commitments come next, then waiting ones. Each names its wait, as `(waiting on room_answered agt_…)`; a wait Lervo no longer watches shows as `(waited on ci_completed PR #888, no longer watched)`. Next come entries whose paths cover a file the session's work touches: its checkout's commits that `origin/main` lacks, and its uncommitted changes. Then come entries from the session's own conversation, then the newest. ADR-0701's entries from work-record fields (`plan/<ID>` results and `review/<ID>` verdict feedback) are left out, because the record holds both. The block takes at most 1,500 characters and never more than what the rules leave of the start budget. An entry whose text does not fit is named by its subject line and memory ID while room is left, so it can be recalled; only one with no room left even for that is recorded as omitted with `character_limit`. An entry whose text arrived at the start is not repeated by a later read in the same session.
- **Before a read or action.** An entry's text, with its memory ID and the acknowledge line, arrives with the first read or write of a path its scope covers, or before an action it names, once per session, within the per-action budget that rules leave. A deny reason carries rules only, so memory rides on the next allowed call. An unscoped entry never rides on an action; it arrives by recall.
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
  - A pull request is never checked, so it is unknown. The knowledge resident checks a tag in the checkout every 10 minutes through the shared anchor check, along with commitments' closes, and delivery uses that answer for 30 minutes.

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
