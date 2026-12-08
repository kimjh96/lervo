# ADR-0763: Name a crossed turn's relation from the conversation links

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0670](0670-let-a-lead-send-work-between-its-own-conversations.md) (where a crossed turn's `relation` comes from), [Lervo ADE core link](../../../../specifications/execution/product-surfaces/ade-core-link.md)
Related: [ADR-0666](0666-let-a-conversation-hold-sub-conversations.md), [ADR-0661](0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md), [ADR-0700](../../work-records/0700-call-agents-only-when-work-changes.md)

## Context

ADR-0670 gives a peer message that crossed from another conversation an `origin`: the `workspaceId` it came from and its `relation` to the receiving conversation. A transcript read back took the relation from the closing line before `Sent from conversation <workspaceId>.`, a guide that `lervo workspace send` wrote: "This work comes from your parent conversation …", "… your sub-conversation …", or "This work comes from …" for `own`.

Commit `270a4d4c3` (`feat(cli)!: let only work records call agents`) removed `lervo workspace send`. Since then a work record carries every crossed turn, and `workCallText` ends it with `Sent from conversation <workspaceId>.` alone. No delivery writes the guide line, so neither a live turn nor a transcript read back names a relation. The ADE drew the same `↗` marker for a parent's and a sub-conversation's message (pli_cd6ec0ce, reported by Mira).

Writing the guide line again would keep the relation in text an agent can read and repeat, and would still leave every turn delivered since `270a4d4c3` without one.

## Decision

- **The relation comes from the conversation links, never from a turn's text.** The core reads the sub-conversation links that the launch records keep (ADR-0666). Seen from the receiving conversation, a turn from its parent is `parent`, and a turn from one of its sub-conversations is `sub`. Any other conversation, including a sibling sub-conversation or a top-level conversation beside it, has no relation, and the interface shows it as a conversation of its own.
- **A member's workspace counts as its conversation.** A member's launch record names its own workspace and the conversation it takes part in (`room`, ADR-0661). The link is that conversation's own record, and a record with read access names no link.
- **A live turn takes the relation the core named when it made the turn.** When the core makes a work call that crossed conversations, it reads the receiving and the source conversation's contexts and keeps the relation with the turn's sender, in memory, for the latest 256 turns. The relation is not written to `plan.work.called`: the record keeps `fromAgentId` and `textDigest` only.
- **A transcript read back takes the relation when it is read.** `transcript.read` with `peerOrigin: true` reads the host's launch records once for the page and names each crossed turn's relation from them. Launch records that cannot be read name no relation; the turn still names the conversation it came from.
- **`own` is retired.** It named the relation between one lead's conversations that were neither parent nor sub, which only `lervo workspace send` produced. The core no longer sends it. The peer origin schema keeps the value, so a session host or an older core that sends it is still accepted.
- **Guide lines name nothing.** The core and the ADE read only the last closing line, `Sent from conversation <workspaceId>.`, of a delivered turn. A guide line in a turn from before `270a4d4c3` no longer names a relation; such a turn names the relation the links give now.

## State, events, privacy, and failure meaning

- **State.** The relation of a live turn is kept in the resident process with its sender and is lost when the process restarts. A turn read back after a restart takes it from the links as `transcript.read` does.
- **Events.** None are added or changed. `plan.work.called` keeps its fields.
- **Privacy.** The relation names how two conversations the owner already sees relate. It carries no text.
- **Failure meaning.** A launch record file that cannot be read, or a conversation it no longer names, gives no relation. The interface then shows the turn as from another conversation, as it does for a sibling one, and nothing fails.

## Alternatives considered

- **Write the guide line again in `workCallText`.** Rejected: it keeps a product fact in text an agent sees and can repeat, and it does not repair turns already delivered.
- **Record the relation in `plan.work.called`.** Rejected: the relation follows the conversation tree, which the core can read whenever it shows a turn, so a durable copy adds a field that could disagree with the tree.

## Consequences

- The ADE draws the parent and sub-conversation markers again for live turns and for turns read back, including turns delivered since `270a4d4c3`.
- A conversation reparented after a turn was delivered shows that turn with its current relation when read back.
- The ADE's own reading of a delivered turn that reached it unrouted, as a user message, names only the conversation it came from. Only the core reads the links.
