# Agent memory

Status: `proposed`
As of: 2026-12-01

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
   - Entries cross hosts through the candidate exchange that owner rules already use, so an agent on the Mac and on WSL reads the same memory without waiting for the Hub writer of [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md). Hosts are coordinated, never restricted to one ([across hosts](#across-hosts)).
   - Lervo never writes into provider memory.

Two further choices follow from Lervo's invariants rather than from the references:

- **Bound to live state.** An entry can anchor to a pull request head, a plan item, a tag, or a file hash. Delivery checks the anchor and marks a moved one stale. A validity window only says when a fact stopped holding; an anchor checks it against the repository now.
- **Outside the turn.** Capture, cross-check, and curation run in the knowledge resident after the turn. They never spend the working agent's context or time. In Letta, by contrast, the agent spends its own context managing its memory.

## Across hosts

The product owner chose on 2026-12-01 to carry memory over the exchange that already exists, because the Hub writer (ADR-0687 rollout step 3) is paused by the owner, and waiting for it would pause memory with it.

- **Path.** After each capture stage, a Hub-coordinated host publishes its new and changed `agent_memory` versions to the Hub's typed-candidate exchange ([ADR-0467](../../../decisions/knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md)) and imports every other host's. A record holds the entry, its version, its source turn digest and evidence references, and the publishing host's hash; never turn text.
- **What the Hub adds.** Three things, all shipped Hub-first with schema 21: the validator accepts this record kind; the Hub gives each memory record a sequence number on receipt; and it keeps the latest record of each item, within a bound per repository, instead of dropping it once every host has imported it. A rule reaches a late host through Git once applied, but memory has no repository copy, so the exchange is its only path. At the bound, the Hub refuses a new item's record with `agent_memory_retention_full`; the publisher holds it and retries, and every host that reads the exchange sees the full state. Room comes back on its own: an item whose latest record is `dormant`, `superseded`, or a closed commitment is no longer delivered, so it leaves the Hub once every counted host has imported that state. A counted host is one that exchanged with the Hub within one convergence lease lifetime of [ADR-0466](../../../decisions/coordination/sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md), 30 minutes, so a powered-off WSL host or a laptop no longer in use stops holding room after 30 minutes and catches up as a returning host ([across hosts](#across-hosts)) when it comes back. Reaching the bound is also an after-the-fact notice with the count and the subjects holding the room. Until the Hub writer ships, the Hub's sequence stands in for the writer's receipt order of [writes and conflicts](../knowledge-store.md#writes-and-conflicts); when it ships, the retained records move to it in sequence order and the exchange stops carrying memory.
- **One order on every host.** Every host orders an item's versions by the Hub's sequence, never by its own receipt order or capture time, so every host has the same version in effect. A local version not yet sequenced is in effect only on its own host, as a pending write, and takes its place in the order once the Hub sequences it.
- **One judge.** Two sequenced versions that both changed since their common version and differ without contradicting need no verdict: the later sequence is in effect everywhere. When they contradict, only the convergence owner ([ADR-0466](../../../decisions/coordination/sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md)) runs the independent cross-check and publishes its verdict as a sequenced record, with both source turns as evidence. Other hosts apply the verdict and never judge for themselves. A closing record wins over an open one, so a commitment closed on one host stays closed on the other.
- **A late, absent, or returning host.** Hub outages only delay the exchange, as for rule candidates. Meanwhile an agent on the other host receives the entries its host already holds, never a guessed copy, under the store's existing line that the Hub is unreachable and the host may be behind. A host that joins late or returns after more than one lease lifetime imports the items still delivered from the Hub's retained records. It gets the `dormant`, `superseded`, and closed states that left the Hub through a store export from a host that holds them and an import, which Lervo runs itself and reports afterwards; until that import finishes, its deliveries carry the "may be behind" line. When no host that holds those states is reachable, the returning host misses two things: an item closed, made dormant, or superseded elsewhere stays delivered on it in its last known version, and an item created and retired while it was away is missing from its recall. Lervo reports which hosts it is waiting on and runs the import when one of them exchanges again. While the exchange reports `agent_memory_retention_full`, deliveries on every host carry the "may be behind" line, because a held record has reached no other host. Anchors are still checked against the repository at delivery, so an imported entry about a head that has since moved arrives marked stale.
- **Without a Hub.** A single host needs no exchange. Several hosts without a Hub keep separate histories, and `lervo knowledge store export` and `import` merge them item by item, as for rules.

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

- Capture happens in the turn that produced the entry, from one observation (ADR-0458).
- Every entry names its source, changes only on evidence, and can be restored or retired.
- Delivery, reach, and use are measured.
- A real session of one agent in the product team's room shows the result before the conversation note stops.
