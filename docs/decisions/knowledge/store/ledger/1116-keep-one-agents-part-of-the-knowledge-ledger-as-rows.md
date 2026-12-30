# ADR-1116: Keep one agent's part of the knowledge ledger as rows

Status: `accepted`
Decision date: 2026-12-30
Amended by: [ADR-1135](1135-search-an-agents-memory-by-an-index-of-its-words.md) (the rows also hold an index of words, the number over an agent's versions covers those no recall looked at, and the file is `rows-2.sqlite`)
Related: [ADR-0693](../0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (agent memory in the store), [ADR-0969](0969-keep-each-codes-knowledge-ledger-fold-in-its-own-file.md) and [ADR-1017](1017-name-the-knowledge-ledger-fold-by-its-rules.md) (the kept fold), [the kept rows](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md#show-and-recall), `pli_2dcd4354`

## Context

`lervo agent memory show` and `recall` each start a new process that needs one agent's entries. Such a process read two files whole: the kept fold of the store's ledger, 7.5 MB in Lervo's own project, and the list of which agent each item belongs to, 368 KB. Both hold every agent's items, and the fold holds every version ever published. Parsing the fold took 34 ms for the store as it was, 51 ms for one twice as large, and 89 ms for one four times as large. The cost of reading one lesson therefore grew with what all agents had ever written.

## Decision

1. A store keeps the part of its ledger that a read of one agent's memory needs as rows of an SQLite file, `agent-memory/rows-1.sqlite` beside the store. It holds each memory item and each of its versions with its agent and content hash; the owner rules' items, from which the rule set's digest is made; the request IDs of published versions; and one head row: the last store event read, the store's version, the rule set's digest, and whether the store or the repository holds the rules.
2. A read first compares the head row's event with the store's event at that sequence, by hash. When they agree and no later event changes the ledger, it reads its own agent's rows and takes no write lock. Otherwise one transaction adds the later events, or makes the rows again from the whole ledger when the store has another history.
3. The rows replace `agent-memory/owners.json`. The first read that opens a text without a known agent records its agent. When the item's ID proves the agent, that holds for the item and all its versions. Otherwise it holds for the versions with that text only, because another agent's text may replace that of a lesson that rose. A text known to be another agent's is not opened.
4. The rows are a rebuildable projection. A file that SQLite finds unusable, whose tables have another form, or whose rows are not what they were written as is removed and made again. To tell, the file keeps numbers made from everything its rows say: one for the head row, one for the owner rules, and three for each agent, over its versions, its items whose ID proves the agent, and its items whose text alone says it.
   - A read of all an agent's entries checks its rows against those numbers.
   - A read of one subject checks the one item with the subject's ID against that item's latest version, which another row holds, and every item of the agent that only a text names, because any of those may be on the subject. It does not read the agent's other items, so its cost does not follow how much the agent has written.
   - An item's row that is lost leaves its versions, so a read of a subject the agent has nothing on finds neither and costs no more.
   - Agents carried over when the rows are made again are checked first. A wrong one would stay.

   A file that cannot be written leaves the answer as it is: the process makes the rows in memory, and `lervo application attention` shows `agent_memory_rows_<reason>` until a read keeps them.

5. The file is named by the form of its rows, not by the code that wrote them. Code that changes the form, or how an event already read becomes rows, must raise the number in the name.
6. Commands that read every agent's memory still use the ledger. Their cost is that of what they show.

## Rejected alternatives

- **Turn the whole kept fold into rows.** About 50 files read the ledger as one value. Changing all of them is a larger and riskier change, and only the reads of one agent paid for what they did not use.
- **One file for each code, as ADR-0969 has for the fold.** Every install would read the whole ledger again, which is the cost this decision removes.
- **Name the file by a digest of the fold's rules, as ADR-1017 does.** An old and a new release that run in turn would each make the file again. The rows depend on a few fields of two event types. A test compares them with the ledger after each kind of write, so a rule that changes one but not the other fails it.
- **A smaller fold file for each agent.** A write by one agent would leave every other agent's file behind, and each would then be read forward on its own.

## Consequences

- A read of one subject does not see damage to the agent's other rows, nor an item and its versions that were changed or lost together. A lost row of `requests` is not seen either; it matters only when the store holds a repeated request.
- The first read after an upgrade makes the rows from the ledger, and opens every agent's texts to learn whose they are, once for each project. On a doubled copy of the owner's store that took 1,468 ms of CPU time, against 1,415 ms for the old code's first read without its file of agents, each measured once.
- A store event that publishes a version is added to the rows by the next read of one agent, whoever wrote it. That read pays for what changed since the last one.
- A release from before this decision that runs again writes `agent-memory/owners.json` again. It is used by nothing else and stays until the rows are next made.
- When the rules change, the digest is made again from all rules in force. That number is bounded by the rules, not by history.
- A new text of an item without a known agent, such as a lesson that rose to a role or the repository, is opened once, by whichever agent reads first. Of the 5,501 items in Lervo's own project on 2026-12-29, none was without a known agent after one read.
- `show` and `recall` also read the state of the checks against the owner rules whole, 205 KB in Lervo's own project. It keeps only current entries and rules, and its reader allows 4 MiB (`agent-memory-canon-state.ts`).
- A change of the tables that forgets decision 5 is still seen, because their form is compared; two releases in turn would then each make the file again. A change to how the ledger is folded that forgets it would leave old rows in use. The comparison test finds rules that differ for new events; it cannot find that a file made by an older release holds old results.

## Verification

- `agent-memory-rows.test.ts` compares the rows with the ledger after each kind of write, added on and made at once. It covers a restored store, damage to the file, its tables, and its rows, a process killed before it made the tables, and a file that cannot be written. `agent-memory-recall.test.ts` covers replaced and unreadable texts.
- On a copy of the owner's store, six processes made the rows at once, three times over: all 18 answers were right. A process was killed 12 times while it made them, and the next read was right each time.
- [Times before and after](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#one-agents-rows-instead-of-the-ledger), at the size of the owner's store and at twice that size.
- [Times of the installed commands](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#one-agents-rows-instead-of-the-ledger): 0.111.5, which holds this change, against 0.111.4.
