# ADR-0664: Keep a working conversation working

Status: `accepted`
Decision date: 2026-11-29
Amended by: [ADR-0697](0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md) (the backstops hold instead of pausing, and depth resets on an event wake or a resume)
Amended by: [ADR-0700](../../work-records/0700-call-agents-only-when-work-changes.md) (work in the topic is assigned; no budget or depth)
Amended by: [ADR-0821](../../../execution/providers/resource-limits/0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md)
Amends: [ADR-0661](0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md) (sessions from before it), [ADR-0454](0454-open-multi-responder-rooms-and-natural-staffing.md) (the exchange budget and depth), [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md) "Routing" and "What each session knows"
Amended by: [ADR-0821](../../../execution/providers/resource-limits/0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md)

## Context

The owner installed ADR-0661's release on 2026-11-29 and went back to axli's main conversation, "제품 리빌드". The conversation showed three problems:

- **Work still went to separate conversations.**
  - The product owner, Bora, sent each owner's next task to that owner's older conversation with `lervo workspace send`, because the room block still said that work for a conversation a teammate leads goes there.
  - The owners in the main conversation had joined it before ADR-0661, so they could only read there. ADR-0661 kept such sessions reading until the conversation ended, to keep their context.
- **Nobody worked for ten hours.** From 00:15, each owner finished its list and stopped, and its report went to its own conversation. Nothing woke Bora in the main conversation.
- **The room paused itself.** Once the owners did talk in the main conversation, they reached ADR-0454's exchange budget, 12 deliveries in 10 minutes, within minutes. The room showed "Agents paused after reaching the exchange budget". A backstop against loops had become a gate on ordinary teamwork, which AGENTS.md invariant 10 rules out.

## Decision

- **Readers become members.** A session recorded with read access joins the conversation again as a member with the next turn delivered to it: Lervo prepares its member workspace and starts its session there from that turn.
  - The reader's earlier session stays in the conversation's history.
  - The new session starts from the delivered turn, which carries the conversation's recent turns, as any member's first turn does.
  - A join without a turn, such as reopening the conversation, still continues the reader's session.
- **Work in the topic stays in the conversation.** The room block says that work in this conversation's topic goes to the teammate here, by mention, even when that teammate leads conversations of its own. It sends to one of those conversations only work that belongs to that conversation's own topic.
- **The backstops catch loops, not teamwork.** The exchange budget rises from 12 to 48 agent-to-agent deliveries in 10 minutes, and the depth from 8 to 24 turns from the turn that started the chain. Both still pause a loop, as ADR-0454 defines, and an owner's turn still resets them.

## State, events, privacy, and failure meaning

- **State and events:** none new.
  - Upgrading a reader prepares a member workspace as ADR-0661 does, under the same records and events.
  - The pause keeps `room.exchange.paused` and the `room_paused` notice with the new limit.
- **Privacy:** unchanged.
- **Failure meaning:** a reader whose member workspace cannot be prepared fails the join with the start's codes, as any member's first join does.

## Consequences

- An agent that joined the main conversation before ADR-0661 works there from its next turn.
- Bora hands in-topic work to the owner in the conversation, where the owner sees it.
- Reports end the owner's turn in the conversation and wake whoever asked, so no one waits unseen.
- A team of five can work in one conversation for long stretches without pausing.
