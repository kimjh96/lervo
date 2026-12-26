# Agent memory

Status: `proposed`
As of: 2026-12-26

This page records where agent memory and learning stood in late 2026 and what Lervo sets out to do better. [ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) is the decision that follows from it. The owner asked on 2026-12-01 for a step beyond Hermes, not a copy of it. Hermes is one reference point among several.

## Approaches in late 2026

- **Tiered memory the agent manages itself.** Letta (formerly MemGPT) keeps core memory in context, recall memory as searchable history, and archival memory as a long-term store. The agent moves facts between tiers itself ([comparison](https://agentmarketcap.ai/blog/2026/04/08/agent-long-term-memory-architecture-letta-memgpt-langmem-zep)).
- **A memory layer beside the agent.** Mem0 is a vector-first store, with an optional graph mode, that any agent stack can add ([comparison](https://atlan.com/know/best-ai-agent-memory-frameworks-2026/)).
- **Facts with validity in time.** Zep's Graphiti keeps facts in a temporal knowledge graph. Each fact carries a validity window, so a superseded fact stays traceable ([comparison](https://teachaitools.blog/blog/ai-agent-memory-architectures-memgpt-zep-mem0-2026)).
- **Layered stores.** In 2026, production stacks increasingly route working memory, preferences, entity relations, and procedures to different stores instead of choosing one ([survey](https://ttlab.hopto.org/blog/culture/2026-05-16-ai-agent-memory-long-term-context-2026-mem0-zep-letta-cognee-graphiti-anthropic-memory-deep-dive?lang=en)).
- **Evolving playbooks.** Agentic Context Engineering changes the context, not the weights. A generator, a reflector, and a curator grow a playbook from execution feedback without labels. Incremental updates with de-duplication avoid the detail loss of whole rewrites ([paper](https://arxiv.org/abs/2510.04618v1)). Follow-on work keeps separate playbooks per branch, per task family, and globally, so lessons do not interfere across tasks ([RIZZ](https://arxiv.org/pdf/2606.20638)).
- **Hermes Agent.** Nous Research released Hermes Agent in February 2026. It keeps preferences and learned facts in Markdown files and recalls earlier sessions by full-text search with LLM summaries. It also writes skills from completed work and refines them in later use ([docs](https://hermes-agent.nousresearch.com/docs), [guide](https://betterstack.com/community/guides/ai/hermes-agent/)).

Most of these remember for one assistant and one user. They grow memory by the agent's own account of what happened. They retrieve by similarity. They show what was stored and retrieved, but not whether it changed an outcome.

## What Lervo does better

Lervo's agents work as a team on one repository, under an owner who decides and corrects. The five directions below start from that setting. Each names the reference it goes past.

1. **Learn as a team, not one agent.**
   - An agent's entry stays its own until it proves useful beyond it.
   - A lesson that holds across agents rises a level: from the agent, to its role, to the repository. Only decisions and feedback rise. Results, commitments, and entries tied to one event stay with their agent, because two agents recording one merge is not a lesson. A lesson holds when two agents repeat it from different turns and evidence, when two others apply it independently, or when one applies it and the cross-check judges it general. At each level, delivery reaches only the agents the level covers, and a risen entry stays non-canonical.
   - This is the per-branch, per-family, and global layering of evolving playbooks. The difference is that the levels follow the team's structure, and an entry rises on evidence that the independent cross-check confirms, not by curation alone.
2. **Grow into rules and skills.** An entry that keeps reaching the model and keeps holding becomes a candidate for something more durable:
   - a skill candidate, when it is a procedure, under the existing skill learning ([ADR-0543](../../../decisions/knowledge/repository/canonicalization/patterns/0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md));
   - a rule offer, when it is a standing instruction, named in the owner's learned notice.

   Nothing waits for the owner: the entry already reaches the whole team. It becomes an owner rule only when the owner states it, because an owner rule is what the owner said. An entry that stops holding goes dormant with its evidence. Hermes refines the skills one agent wrote; in Lervo, memory is also the path by which agents' lessons become the team's canon.

3. **Deliver at the right moment, unasked.** Entries arrive before the read or action their scope or anchors match, as owner rules already do ([delivery](delivery.md)). Within one budget and once per session, the agent gets them before it thinks to search. Search-on-demand recall, as in Hermes and Letta, is the fallback, not the main path.
4. **Judge by effect.**
   - Every entry's delivery, reach, and use are recorded.
   - The turns an entry reached are compared with what followed: did their checks pass, and was the work corrected or redone?
   - The comparison is like for like: turns whose scope matched the entry but the budget cut it, and the same agent's turns on that scope before the entry existed. A turn that already holds the entry in context, or one on another subject, is no baseline, and a flaky test is noise.
   - An effect signal only makes a candidate for the independent cross-check. Records start now; dormancy by effect waits for the baseline.
   - Memory is kept for changing outcomes, not for being large. This goes past validity windows: a fact can be valid and still useless.
5. **The same memory on every provider and host.**
   - Memory lives in the project's knowledge store, not in a provider's private memory. Claude and Codex sessions of the same agent read the same entries.
   - Lervo runs on one host today ([hosts](#hosts)). When more than one host returns, memory moves with the host store, never through provider memory.
   - Lervo never writes into provider memory.

Two further choices follow from Lervo's invariants rather than from the references:

- **Bound to live state.** An entry can anchor to a pull request head, a plan item, a tag, or a file hash. Delivery checks the anchor and marks a moved one stale. A validity window only says when a fact stopped holding; an anchor checks it against the repository now.
- **Outside the turn.** Entries come from work records as they change ([ADR-0701](../../../decisions/knowledge/store/0701-take-agent-memory-from-work-records-not-from-reading-turns.md)), and curation runs in the knowledge resident after the turn. They never spend the working agent's context or time. In Letta, by contrast, the agent spends its own context managing its memory.

## Reading a step against the lessons (trial)

[ADR-0928](../../../decisions/knowledge/store/agent-memory/0928-try-holding-a-step-once-to-read-it-against-the-agents-lessons.md) tries one step more than delivery: a covered call is refused once, so the agent reads it against its lessons before it runs. It is off unless a trial runs.

- **Policy:** `packages/repository-knowledge-runtime/src/lesson-comparison.ts` decides the arm of a turn and whether a call is held. `apps/cli/src/lesson-comparison-delivery.ts` asks it from the pre-tool hook. `apps/cli/src/lesson-comparison-drafts.ts` reads from the transcript whether two calls were drafted in one message.
- **State:** `packages/repository-knowledge-runtime/src/lesson-comparison-store.ts`, through the `turn-trial-store.ts` it shares with the trial below, keeps it in `.lervo/state/knowledge/lesson-comparison/`. `trial.json` holds `id`, `startedAt`, and `endsAt`. Each trial has a directory with one file for each turn, and `outside.json`, which counts the calls in no arm: `unnamedTurn` and `trialFull`.
- **A turn** keeps its context event as `key`, `trialId`, `arm`, `openedAt`, `provider`, the digest of its `session`, `agentId`, `transcriptPath`, `lessons` (how many it held in full), `firstCall`, the count of its `calls`, its `holds`, and `pastLimit`.
- **A hold** keeps the refused `draft` (`toolUseId`, `at`, `digest`), its `kinds`, the `answer` that ran in its place, the digests of answers another check `refused`, and one `state`:
  - `waiting`: no call has answered it.
  - `sent_same`: the same call ran.
  - `sent_changed`: a call drafted after the refusal ran in its place.
  - `unclear`: a call ran in its place, but Lervo cannot tell when it was drafted.
- **Privacy:** the state is private to the host. It holds the digest of a call, never its text or a lesson's text.
- **Bounds:** 12 holds for each turn and 16,384 turns for each trial. No turn is dropped. Starting a trial removes the turns of earlier trials that have not changed for 90 days.
- **Failure:** a file that does not read holds no call and is not written over. `lervo knowledge lesson-comparison report` counts it as unreadable. The report never says whether a turn broke a lesson.

## Recording a text's duties before the next step (trial)

[ADR-0974](../../../decisions/knowledge/store/agent-memory/0974-try-having-an-agent-record-a-texts-duties-before-its-next-step.md) tries another step. When a tool call's answer gives an agent a rule or a lesson in full, the answer also asks it to record each duty of that text, with its evidence, before its next step. It refuses no call. It is off unless a trial runs, and it can run beside the trial above.

- **Policy:** `packages/repository-knowledge-runtime/src/duty-check.ts` decides the arm of a turn and which answers are places. `apps/cli/src/terminal-given-entry.ts` names the text an answer gave, and `apps/cli/src/duty-check-delivery.ts` adds the request to it.
- **State:** `packages/repository-knowledge-runtime/src/duty-check-store.ts` keeps it in `.lervo/state/knowledge/duty-check/`, laid out like the lesson trial's, with a lock of its own.
- **A turn** keeps its context event as `key`, `trialId`, `arm` (`ask` or `control`), `openedAt`, `provider`, the digest of its `session`, `agentId`, `transcriptPath`, its `places`, and two counts of answers it did not name: `pastLimit`, past its 4 places, and `noRoom`, when the provider's limit left the request no room.
- **A place** keeps the `entry` (`kind`, `id`, `title`, and `contentHash`), the `toolUseId` of the call it answered, `at`, the `decision` (`context` or `deny`), and the `duties` the agent wrote with their time, or null.
- **Privacy:** the state is private to the host. It holds the agent's own words about the duties, at most 16 KiB for each place, and never the text of the rule or lesson.
- **Failure:** the answer goes out without the request when the state does not read or 300 ms have passed. `lervo knowledge duties report` counts files that do not read. It never says whether a turn broke a text.

## Hosts

The owner retired the Hub on 2026-12-01 and works on one Mac ([ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md)). Memory lives in that host's store, so every session of an agent reads the same entries, whichever provider runs it. An earlier draft carried memory between hosts over the Hub's candidate exchange, with a Hub sequence, a single judge, and bounded retention. It is withdrawn with the Hub. A redesigned Hub decides again how memory crosses hosts. Until then, `lervo knowledge store export` and `import` move a store, memory included, from one host to another.

## Against core outcomes

ADR-0693 measured against [core outcomes](../../../product/vision/core-outcomes.md):

- **Closes:**
  - Hermes immediate memory for an agent's own work, extending [ADR-0467](../../../decisions/knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md)'s owner-turn capture to agents.
  - Hermes conversation recall over memory entries, marked non-canonical.
  - [ADR-0458](../../../decisions/execution/orchestration/improvement/0458-learn-from-single-observations-and-run-standing-autonomy.md)'s single-observation candidate, for agent memory.
- **Goes beyond the references:** [what Lervo does better](#what-lervo-does-better).
- **Does not close:**
  - Recall over the raw messages of a conversation. ADR-0458's message corpus stays open: message text stays in the providers' transcripts, and entries carry what later work needs.
  - Portable skill learning ([ADR-0543](../../../decisions/knowledge/repository/canonicalization/patterns/0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md)), which this reuses the `Stop` work record from but does not change.
  - Progressive disclosure of documents, skills, and tools, beyond rules and memory.

## Kept from the earlier conditions

- An entry is written when the work record that shows it changes, from one observation (ADR-0458), not by an AI reading the turn (ADR-0701).
- Every entry names its source, changes only on evidence, and can be restored or retired.
- Delivery, reach, and use are measured.
- A real session of one agent in the product team's room shows the result before the conversation note stops.
