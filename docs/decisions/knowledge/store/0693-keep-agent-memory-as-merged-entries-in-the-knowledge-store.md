# ADR-0693: Keep agent memory as merged entries in the knowledge store

Status: `proposed`
Decision date: 2026-12-01
Amends: [ADR-0648](../../coordination/conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md) (the per-turn conversation note is removed)
Related: [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0692](../../distribution/0692-raise-the-event-writer-target-to-schema-20-for-the-knowledge-store.md), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#agent-memory), [delivery](../../../specifications/knowledge/knowledge-store/delivery.md)

## Context

What an agent remembers today is the room's conversation note (ADR-0648): after each turn another agent's mention delivered, the first 512 characters of the agent's last message, with code and quotes removed. A session's room block recalls the agent's three newest notes, up to 2,048 bytes, at every start.

On 2026-12-01 the owner asked where agents' own context and knowledge stood. The notes are the clearest case of what the owner called stuffing:

- They are message fragments, cut mid-sentence, not results or decisions. The product owner's session starts with its own earlier replies, truncated.
- They are recalled whole at every start, relevant or not, and never merged. A decision restated in five turns is five notes.
- Nothing measures whether a recalled note was used, and nothing retires a wrong one before its 30 days end.

The knowledge store already has what memory needs: versioned items, delivery where needed and once per session within a budget, recorded and observed deliveries, and a lifecycle that decides state on evidence. Agent memory should use these, not a second path.

## Decision

1. **An entry, not a note.** An agent's memory is a set of `agent_memory` items in the project's knowledge store. Each entry holds `agentId`, a `subject` (a short topic key, such as `knowledge-store/schema-20`), a `kind` (`result`, `decision`, or `feedback`), a text of at most 600 characters, an optional scope (`paths` and `actions`, as rules have), and `evidenceRefs`. Its item ID derives from the agent and the subject, so a later entry on the same subject is a new version of that item: it merges, never adds.
2. **What writes it, and when.** Nothing is written per turn.
   - **Results** come from what Lervo observed, not from the agent's words. A merged pull request, a release, or a closed plan item the agent finished each write a `result` entry, with the event or commit as evidence.
   - **Decisions and feedback** are written by the agent with `lervo agent memory record --kind decision|feedback --subject <subject> --evidence <ref>`, from text it gives on stdin. Agents run it as bookkeeping, as they do `lervo workstream update`, and never ask the owner to. Owner feedback to one agent that intake classifies as about that agent's work becomes that agent's `feedback` entry instead of a repository rule.
   - Every entry needs evidence: an event ID, a commit, or the owner turn's digest. An entry without evidence is refused.
3. **Delivered where needed, to its own agent only.** Delivery follows ADR-0687's delivery rules, in the agent's own sessions only, which Lervo knows by the session's agent identity. A session with no agent identity, such as the owner's terminal, receives no agent memory.
   - Session start carries no memory text, only one line per subject, at most five, newest first, within the existing 2,000-character start budget.
   - An entry's text arrives with the read or action its scope matches, or when the prompt names its subject, within the same per-action budget as rules and once per session.
   - The room block's "Your own notes" section is removed.
4. **Measured like rules.** Deliveries and observed reach record memory entries next to rules. Acknowledgements name the entries an agent applied, as they name rules. Usage reports memory per agent and per subject.
5. **Kept current by the rule lifecycle.**
   - An entry goes `dormant` or `superseded` on evidence, the same way and through the same decisions as a rule. A later decision on the same subject supersedes by merging. A result a revert undid goes dormant, with the revert as evidence.
   - Dormancy for an entry that goes unused stays off until citation can be measured.
   - The owner restores or retires an entry the way they restore a rule.
6. **Schema 21, readers first.** Schema 20 is frozen as shipped in 0.77.0, so the `agent_memory` item kind and the memory fields of delivery, observation, and acknowledgement are schema 21. As with ADR-0692, the release that adds the readers also raises the writer target to 21. Activation still waits for every reader, the Hub included, so the Hub moves first. No memory is written until then.
7. **The conversation note is removed.** The room stops writing `conversation_note` and stops recalling notes at session start. `agent.context` keeps reading notes already written until they expire, and none is migrated, because fragments are what this decision removes.

## Consequences

- An agent starts with at most five subject lines of its own memory, not its last three replies. Text arrives when its work reaches the subject.
- Results need no agent effort. Decisions and feedback depend on agents recording them; the first PR measures how often they do, from entries per agent per day.
- Memory is in the store, so it waits for the same migration as rules. Until a repository's authority is `store`, entries are written, but only the agent's own sessions on hosts with the store read them.
- One more schema version and writer activation, with the Hub-first deploy order of ADR-0692.

## Verification

- An entry on the same subject merges: one item, a new version.
- A session with no agent identity receives none.
- Session start carries subject lines only.
- An action whose scope matches receives the entry once.
- A delivered entry appears in the delivery and observed records.
- A real session of one agent in the product team's room starts with merged subject lines instead of truncated replies, and receives an entry's text only when its work reaches the subject.

## Rollout

1. This ADR and the spec, reviewed by Orin.
2. Schema 21 with the readers, and the writer target.
3. The store items and `lervo agent memory record` and `show`.
4. Result capture from merges, releases, and plan items.
5. Delivery and measurement.
6. Removal of the conversation note and of the room block's notes.
7. Verification in a real session, before the agent's notes stop.
