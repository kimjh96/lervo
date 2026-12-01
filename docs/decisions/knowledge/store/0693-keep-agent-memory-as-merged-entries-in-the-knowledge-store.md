# ADR-0693: Keep agent memory as merged entries in the knowledge store

Status: `proposed`
Decision date: 2026-12-01
Amends: [ADR-0648](../../coordination/conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md) (the per-turn conversation note is removed)
Related: [ADR-0458](../../execution/orchestration/improvement/0458-learn-from-single-observations-and-run-standing-autonomy.md), [ADR-0543](../repository/canonicalization/patterns/0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md), [core outcomes](../../../product/vision/core-outcomes.md), [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0692](../../distribution/0692-raise-the-event-writer-target-to-schema-20-for-the-knowledge-store.md), [agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#agent-memory), [delivery](../../../specifications/knowledge/knowledge-store/delivery.md)

## Context

What an agent remembers today is the room's conversation note (ADR-0648): after each turn another agent's mention delivered, the first 512 characters of the agent's last message, with code and quotes removed. A session's room block recalls the agent's three newest notes, up to 2,048 bytes, at every start.

On 2026-12-01 the owner asked where agents' own context and knowledge stood. The notes are the clearest case of what the owner called stuffing:

- They are message fragments, cut mid-sentence, not results or decisions. The product owner's session starts with its own earlier replies, truncated.
- They are recalled whole at every start, relevant or not, and never merged. A decision restated in five turns is five notes.
- Nothing measures whether a recalled note was used, and nothing retires a wrong one before its 30 days end.

The knowledge store already has what memory needs: versioned items, delivery where needed and once per session within a budget, recorded and observed deliveries, and a lifecycle that decides state on evidence. Agent memory should use these, not a second path.

The owner listed Hermes's memory strengths as a reference in [core outcomes](../../../product/vision/core-outcomes.md): capture in the turn, and recall of earlier promises. On 2026-12-01 the owner added that Lervo must not copy Hermes, which may already be dated, but go a step further in its own way. [Agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md) surveys late-2026 approaches, Hermes among them, and sets five directions for Lervo: learn as a team, grow into rules and skills, deliver at the right moment unasked, judge by effect, and keep the same memory on every provider and host. This decision implements them and keeps the earlier conditions: capture in the turn, a named source, undo, measurement, and a real-session check.

## Decision

1. **An entry, not a note.** An agent's memory is a set of `agent_memory` items in the project's knowledge store. Each entry holds:
   - `agentId` and the `workspaceId` it came from;
   - a `subject`, a short topic key such as `knowledge-store/schema-20`;
   - a `kind`: `result`, `decision`, `feedback` (a correction the agent received), or `commitment` (what it promised to do);
   - a text of at most 600 characters;
   - an optional scope (`paths` and `actions`, as rules have);
   - its `source`: the turn's work digest and the evidence it rests on;
   - optional `anchors`, the live state it is about: a pull request and its head, a plan item, a release tag, or a file and its content hash;
   - its `level`: `agent` when written, and `role` or `repository` after it rises (decision 8).

   Its item ID derives from the agent and the subject, so a later entry on the same subject is a new version of that item: it merges, never adds. A `result` on a subject closes the `commitment` it fulfils.

2. **Captured in its turn, from one observation.** Capture follows ADR-0458: the turn is the unit. Nothing waits to be batched, and nothing waits for a second observation.
   - When an agent's turn ends, the `Stop` hook's bounded work record (ADR-0543) is queued with the agent's identity. The knowledge resident reads that one turn and writes its results, decisions, corrections, and commitments as entries within 10 minutes, in the next resident cycle. Owner-turn capture (ADR-0467) skips sessions bound to an assignment workspace, because their prompts come from Lervo or another agent; this capture reads exactly those sessions, for the agent's own work. A turn that produced none writes nothing. A result needs verified evidence from the turn, such as a passing check, a merge, or a commit; Lervo never takes the agent's word for it.
   - Results that Lervo observes directly, such as a merged pull request, a release, or a closed plan item, are written without reading the turn.
   - An agent may record one itself with `lervo agent memory record --kind <kind> --subject <subject> --evidence <ref>`, as bookkeeping it never asks the owner to do.
   - Owner feedback that intake classifies as about one agent's work becomes that agent's `feedback` entry instead of a repository rule. When the classification is unsure, it stays a rule. Every feedback that becomes memory instead is named in the after-the-fact notice, so a rule never disappears silently.
   - Acceptance runs through the independent cross-check that owner-rule capture already uses. A second reader checks the captured entry against the turn and its evidence before the entry is written. An entry that passes is `accepted`; one the cross-check cannot settle is held with its reason, never written unchecked. Used-in-practice evidence (ADR-0458) is a second path, but agents rarely name memory in acknowledgements, so until citation is measurable it accepts almost nothing, and nothing waits on it. Every entry, accepted or not, is delivered as non-canonical memory with its source. An entry the agent or the owner contradicts is superseded by the contradicting entry, with that turn as evidence.
3. **Delivered where needed, to the agents its level covers.** Delivery follows ADR-0687's delivery rules. An `agent` entry reaches only that agent's sessions, which Lervo knows by the session's agent identity, on any provider: a Claude session and a Codex session of one agent read the same entries, and Lervo never writes into provider memory. A session with no agent identity, such as the owner's terminal, receives no agent memory. Delivery before the matching read or action is the main path; recall is the fallback.
   - Session start carries no memory text, only subject lines, ordered by relevance to the session's current work: open commitments first, then entries whose anchors or scope match its assignment, its plan item, the room's open pull requests, or its first prompt. The lines fill a share of the 2,000-character start budget by characters, starting at five lines' worth. Which lines the session went on to read is recorded, so that share is tuned on data.
   - An entry's text arrives with the read or action its scope matches, or when the prompt names its subject, within the same per-action budget as rules and once per session.
   - The room block's "Your own notes" section is removed.
   - **Handoff.** When a mention or an assignment hands an agent work on a subject another agent holds entries for, the receiving session gets those entries' subject lines, with their agent and source, marked non-canonical. Their text arrives as for its own entries.
   - **Against canon.** Before delivery, an entry whose subject a current owner rule or accepted ADR decides differently is held back and flagged for its owner agent to supersede. Canon wins over memory.
   - **Anchored, so it goes stale visibly.** Before delivery, each anchor is checked against the repository and the plan: a head that moved, a pull request that merged or closed, a plan item that closed, or a file whose hash changed. An entry whose anchor moved is delivered marked stale, with the current state beside it, so no agent acts on a head that is gone. When the anchor's change fulfils the entry, the entry becomes a `result`. A `commitment` names what closes it, such as a merge, a plan item, or an answer in a conversation, and closes itself when that happens. Recall returns checked state, not only matching text.
   - **Recall.** `lervo agent memory recall <query> [--conversation <id>]` finds earlier entries, including dormant and superseded ones, by lexical search over subject and text. It is scoped to the asking agent, and to one conversation when named. The prompt hook recalls only on structure, never on keywords or substrings, as the grounding contract requires. It recalls when the prompt names an anchor an entry holds: a pull request or plan item ID, a commit, or a path. It also recalls when the existing semantic grounding stage classifies the prompt as asking about earlier work. It then delivers at most three matches within the budget. Every recalled entry says it is non-canonical and names its source turn and conversation, and its delivery is recorded like any other.
4. **Measured like rules, and judged by effect.** Deliveries and observed reach record memory entries next to rules. Acknowledgements name the entries an agent applied, as they name rules. Usage reports memory per agent and per subject. Each turn an entry reached also records what followed on its subject: whether the turn's checks passed, and whether the work was corrected, reverted, or redone. An entry whose turns are corrected on its subject is a contradiction candidate for the cross-check. An entry delivered often with no difference in what followed becomes a dormancy candidate, once turns without it give a measurable baseline.
5. **Kept current by the rule lifecycle.**
   - An entry goes `dormant` or `superseded` on evidence, the same way and through the same decisions as a rule. A later decision on the same subject supersedes by merging. A result a revert undid goes dormant, with the revert as evidence.
   - Dormancy for an entry that goes unused stays off until citation can be measured.
   - The owner restores or retires an entry the way they restore a rule.
6. **Schema 21, readers first, and the last one an item kind forces.** Schema 20 is frozen as shipped in 0.77.0, and its item kind is a closed enum, so the `agent_memory` item kind and the memory fields of delivery, observation, and acknowledgement are schema 21. Schema 21 also opens item kind for reading to a pattern, while writing still accepts only known kinds, and a reader test proves an unknown kind folds without harm. A later kind then needs neither a new schema nor a new writer activation. As with ADR-0692, the release that adds the readers also raises the writer target to 21. Activation still waits for every reader, the Hub included, so the Hub moves first. No memory is written until then.
7. **The conversation note is removed.** The room stops writing `conversation_note` and stops recalling notes at session start. `agent.context` keeps reading notes already written until they expire, and none is migrated, because fragments are what this decision removes.

8. **Learn as a team.** An entry rises a level when it holds beyond its agent:
   - to `role`, when agents of one role hold entries on the subject that the conflict check finds repeating, or when another agent of the role received it by handoff or recall and acknowledged applying it;
   - to `repository`, when it holds that way across two roles.

   Each rise passes the independent cross-check, is a versioned write the owner can undo, and is named in the after-the-fact notice. Nothing waits for the owner. A `repository` entry that keeps reaching the model and holding grows further:
   - a procedure becomes a skill candidate under ADR-0543;
   - a standing instruction is offered to the owner in the learned notice as a rule. It is already delivered to the team; it becomes an owner rule only when the owner states it, because an owner rule is what the owner said.

## What this closes, against core outcomes, and what it does not

- **Closes:**
  - Hermes immediate memory, for an agent's own decisions, corrections, commitments, and verified outcomes, captured in their turn. It extends ADR-0467's owner-turn capture to agents.
  - Hermes conversation recall, scoped to the agent or the conversation and marked non-canonical, over memory entries.
  - ADR-0458's single-observation candidate and used-in-practice promotion, for agent memory.
- **Goes beyond the references:** the five directions and two further choices of [agent memory](../../../specifications/knowledge/knowledge-store/agent-memory.md#what-lervo-does-better).
- **Does not close:**
  - Recall over the raw messages of a conversation. ADR-0458's message corpus stays open: message text stays in the providers' transcripts, and entries carry what later work needs.
  - Portable skill learning (ADR-0543), which this reuses the `Stop` work record from but does not change.
  - Progressive disclosure of documents, skills, and tools, beyond rules and memory.

## Consequences

- An agent starts with at most five subject lines of its own memory, not its last three replies. Text arrives when its work reaches the subject.
- Capture needs no agent effort: the resident reads the turn. Its cost is one bounded provider read per agent turn, within the knowledge resident's existing budget, and a turn that is over budget is held with a reason, never dropped.
- Memory is in the store, so it waits for the same migration as rules. Until a repository's authority is `store`, entries are written, but only the agent's own sessions on hosts with the store read them. Until the Hub writer (ADR-0687 rollout step 3), memory written on one host is not read by the same agent on another. That is an accepted limit: the agents of this team work on the Mac, and keeping the note for the rest would keep the stuffing this decision removes.
- One more schema version and writer activation, with the Hub-first deploy order of ADR-0692.

## Verification

- An entry on the same subject merges: one item, a new version.
- A turn with a decision writes a `candidate` within 10 minutes, and a turn with none writes nothing.
- A result without verified evidence is refused.
- Recall finds an entry by its subject for the asking agent only and labels it non-canonical.
- A captured entry is accepted only after the independent cross-check passes, and one it cannot settle is held with a reason.
- A prompt that names a pull request an entry anchors recalls that entry, and a prompt that only contains a matching word recalls nothing.
- A session with no agent identity receives none.
- Session start carries subject lines only, open commitments first, ordered by relevance to the current work.
- An entry whose pull request head moved is delivered marked stale with the current head. A commitment closes when the merge it names lands.
- A schema 21 reader folds an item of an unknown kind without harm.
- An action whose scope matches receives the entry once.
- A Codex session and a Claude session of one agent receive the same entry.
- Two agents of one role with repeating entries on a subject produce one `role` entry after the cross-check, named in the notice, and undo returns both.
- A turn an entry reached records its checks and any correction on the subject.
- A delivered entry appears in the delivery and observed records.
- A real session of one agent in the product team's room starts with merged subject lines instead of truncated replies, and receives an entry's text only when its work reaches the subject.

## Rollout

1. This ADR and the spec, reviewed by Orin.
2. Schema 21 with the readers, and the writer target.
3. The store items, and `lervo agent memory record`, `show`, and `recall`.
4. Capture in the turn from the `Stop` work record, and results from merges, releases, and plan items.
5. Delivery and measurement, with the handoff and the check against canon.
6. Removal of the conversation note and of the room block's notes.
7. Verification in a real session, before the agent's notes stop.
8. Effect records, team levels, and growth into skills and rule offers.
