# ADR-0666: Let a conversation hold sub-conversations

Status: `accepted`
Decision date: 2026-11-29
Amends: [ADR-0657](0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md) (conversations agents start), [ADR-0644](0644-keep-agent-coordination-in-conversations.md) (reporting back), [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md)
Amended by: [ADR-0695](0695-close-finished-conversations-from-the-core.md) (the core closes finished conversations without a declaration)
Amended by: [ADR-0700](../../work-records/0700-call-agents-only-when-work-changes.md) (results and answers cross by record, not mention)
Amended by: [ADR-0879](../../work-records/0879-carry-work-that-waits-for-the-owner-to-the-conversation-above.md)
Related: [ADR-0661](0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md), [ADR-0664](0664-keep-a-working-conversation-working.md)

## Context

On 2026-11-29 the owner weighed whether agents should work in the main conversation or in separate ones. A separate conversation where the people involved work together has real strengths:

- its context stays narrow and deep;
- the main conversation stays readable;
- independent streams of work run side by side.

What had hurt in axli was not the separation itself:

- **Reports never came back.** When an owner in its own conversation mentioned Bora, a copy of Bora joined that conversation and answered there. The main conversation got only a quiet "answered in" line, so neither Bora there nor the owner knew how the work stood, and a ten-hour stall went unseen.
- **Conversations scattered.** Nothing said which conversation a separate one belonged to, so the list grew flat and unrelated.

The owner asked that separate work be possible, that its results come back, that the interface stay clean, and that sub-conversations not pile up. A count limit was rejected as a patch.

## Decision

- **A conversation an agent starts from another is that conversation's sub-conversation.**
  - Every hosted session carries its conversation's ID as `LERVO_CONVERSATION_ID`. `lervo workspace start --started-by` records that conversation as the new one's `parent`.
  - The owner's own conversations stay at the top level.
- **Reports go up, and answers come down.**
  - In a sub-conversation, a mention of the agent that started it is delivered to that agent in the parent conversation, as a report. It does not join a copy of that agent here.
  - The sub-conversation shows "Reported to Bora in <parent>", and the parent opens the report with "Kian reported from <sub-conversation>".
  - When that agent's answer in the parent mentions the reporter, the answer goes back down to the sub-conversation: "Answered Kian in <sub-conversation>" in the parent, and "Bora answered from <parent>" below.
  - Other mentions stay where they are made, so the people involved can join a sub-conversation and work there together, each from its own worktree (ADR-0661).
- **When to open one.** The room block gives the rule:
  - **A sub-conversation:** a long, separate stream of work with its own goal over many turns; a deep exchange between specialists that the owner need not follow line by line; or work that runs alongside other work.
  - **The conversation itself:** short work, answers, decisions, and coordination.
  - **No duplicates:** work on the topic of an open sub-conversation goes there with `lervo workspace send`, never to a new one. The block lists the conversation's open sub-conversations.
  - The owner's word overrides this, either way.
- **Sub-conversations close when their work is done.**
  - The lead runs `lervo workspace done` after its final report. The conversation's host-side profile records `doneAt`.
  - Once none of its sessions works or waits on the owner, and the owner is not reading it, the ADE closes it as the header's close would, with the same rules: uncommitted work is copied, and a refusal leaves it open.
  - There is no count limit: what keeps the list short is this lifecycle together with reuse by topic.
- **In the sidebar,** sub-conversations nest under their parent:
  - indented, with a thin guide line, one type step smaller and quieter;
  - each child row shows its working agents' marks;
  - the parent has a fold at its row's end;
  - a folded parent keeps, in one working ring, the marks of the agents working in it and in the sub-conversations its fold hides, so folding never makes a working conversation look idle (owner, 2026-12-02); it also shows its pin, and the amber dot when one of its sub-conversations needs the owner;
  - a sub-conversation whose parent is gone nests under its nearest listed ancestor, and shows at the top level only when none is listed (amended 2026-11-29, below).
- **In the header,** a sub-conversation's title follows its parent's name, quieter, which opens the parent.

## State, events, privacy, and failure meaning

- **Launch record.** The lead's record keeps `parent`, the workspace ID of the conversation it was started from. It holds identifiers only.
- **Conversation profile.** The host-side profile file (`hosted-conversations.json`) gains `doneAt`.
- **`workspace.list`.** It reports `parentWorkspaceId` and `doneAt`.
- **Session environment.** `LERVO_CONVERSATION_ID` names the session's conversation. It is an identifier, not private.
- **Events.** None new. Crossings record no mention receipt. Their lines are `lervo_notice` items with the codes `reported_to`, `reported_from`, `answered_to`, and `answered_from`, which carry the agent's name and the other conversation's ID.
- **Failure meaning.** `lervo workspace done` refuses with:
  - `agent_not_lead` from a session that does not lead the conversation;
  - `conversation_not_sub` for a conversation the owner opened.

  A close the core refuses leaves the sub-conversation listed, and the ADE does not try it again while it runs.

## Consequences

- Deep work happens where its people are, and its reports reach the conversation the owner watches.
- The answer to a report reaches the agent that holds the work's context, never a copy.
- Finished sub-conversations leave on their own, so the list holds only live work.
- The ADE rooms specification, the ADE sessions specification's list, and the motion specification follow.

## Amendment (2026-11-29): nest under the nearest listed ancestor

On 2026-11-29 Juno started a conversation from inside a sub-conversation, so its parent was that sub-conversation. The owner then closed the parent, and the conversation moved to the top level of the sidebar. The owner read it as a new main conversation and asked where it had come from. Its own parent had come from a conversation still listed.

- **`workspace.list`** reports `ancestorWorkspaceIds`: the conversations above a sub-conversation, nearest first. The core reads them from the lead records the host still keeps, closed conversations included. It stops at a conversation without a kept record, at a cycle, or after 16. `parentWorkspaceId` stays the direct parent.
- **The sidebar** nests a sub-conversation under its nearest listed ancestor. The sidebar has one level, so any sub-conversation, at any depth, shows under its top-level conversation. Before this, a sub-conversation of a sub-conversation did not show at all. A sub-conversation with no listed ancestor, or one from an older core, which names only its parent, still shows at the top level.
- **The header** names the same conversation the sidebar nests it under.
- **Failure meaning.** An ancestor whose record left past the records' bound ends the walk; the conversation nests under the nearest one before it, or shows at the top level.

A separate line saying where an orphaned sub-conversation started (plan `pli_3e4d850a`) was considered. It is superseded: nesting under the nearest listed ancestor already shows where the work belongs, and the closed parent's title is no longer known to the interface.
