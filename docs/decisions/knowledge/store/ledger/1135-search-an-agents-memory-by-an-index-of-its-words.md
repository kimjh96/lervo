# ADR-1135: Search an agent's memory by an index of its words

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1116](1116-keep-one-agents-part-of-the-knowledge-ledger-as-rows.md) (decisions 1, 4, and 5: what the rows hold, how a damaged one is found, and what raises the file's number)
Related: [ADR-0693](../0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (recall), [show and recall](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md#show-and-recall), `pli_8f6f8fcf`

## Context

ADR-1116 gave a read of one agent's memory rows of its own, so its cost stopped following what other agents wrote. `lervo agent memory recall` still opened, hashed, and parsed every current text of the asking agent and up to 512 replaced ones, then searched them and returned at most five. In Lervo's own project that was 873 texts for one agent on 2026-12-30. In the installed 0.111.5 the 95th percentile of `recall` was 1,000 to 1,104 ms against the target of 1 s, while `show <subject>`, which opens only what it shows, took 511 to 589 ms. The cost followed everything the agent had ever written.

A text never changes under its content hash, so the words it is found by never change either.

## Decision

1. The rows also hold an index from each word to the agent's texts that hold it. A recall opens a text once, when no recall of its agent looked at it before, and keeps its words. After that it opens only the texts it returns. The words are kept as the first 8 bytes of their SHA-256, never as text.
2. Each word's texts are kept in the order a recall answers in, the newest version first. Each row names the next one, and the words of an agent are linked in the same way. A new text adds one row for each of its words and changes at most that row's neighbours, so its cost does not follow how many texts hold the word.
3. A search reads at most the 1,024 newest texts of each word it was asked for (`WORD_TEXTS_LIMIT`). A text that another word led to is still counted for a word whose newest texts end before it, by a look at that one row. When a text that was passed over could have been among the results, the recall says so in `agent_memory_recall_incomplete`, with how many there are. When none could, it says nothing.
4. The answer is otherwise what a search of every text gives: the texts that hold the most words first, then the newest, each text once as its newest version. Among texts that one version gave, those in effect come first, as before.
5. A recall opens at most 512 replaced texts that it has not looked at. The next recall goes on from there, where each one used to stop at the same 512. An unread text stays one to look at, so each recall tries it again and counts it.
6. The numbers that ADR-1116 decision 4 keeps over an agent's versions now cover only the versions no recall looked at. A version that was looked at is checked when it is found, against its text's row, its item, and the item's latest version. A lost or changed row of a word or a text breaks the chain or the number of the row that a search reads, and the rows are then made again. Adding a text makes the same check before it writes beside a gap, because a new word there would close the chain over the lost one.
7. The file is now `agent-memory/rows-2.sqlite`, and making it removes `rows-1.sqlite`. Code that changes how a text becomes words must raise the number too, as ADR-1116 decision 5 asks of the form and of how events become rows.

8. One recall keeps and searches one set of rows. When the file refuses a write, the recall goes on in memory to its end and looks there again at what those rows lack. Another process's write lock stops writes and not reads, so a recall that chose the rows anew for each step kept its texts in memory, searched the file, and answered with nothing or less.

## Rejected alternatives

- **Keep each text's words in one row of that text.** It ends the opening, but a recall still reads a row for everything the agent wrote. This was built first.
- **Keep a word's texts as one list.** Adding a text rewrites the list of every common word, so a new lesson costs more the more there are.
- **SQLite's full-text search.** It splits words by rules of its own. A recall finds a path whole and by its parts, and a changed answer was not the aim. It would also keep the words themselves outside the content store.
- **Read all texts of a common word.** The answer never needs a warning then, but a query with one common word costs what the agent ever wrote.

## Consequences

- The first read after an upgrade makes the rows again and opens every agent's current texts to learn whose they are, as ADR-1116 describes. The first recall of each agent also keeps the words of its texts. On a copy of the owner's store that took 1.7 s of CPU time and 3.2 s in all, and the first recall of a second agent took 1.1 and 2.7 s, each measured once at a load average of about 40. Six processes that did it at once gave the same answers, twice over.
- An unreadable text that is not among the results was counted by every recall before. Now a text that was read once and is lost later is noticed only when a recall would return it. A text that could not be read the first time is still counted each time.
- While another process holds the file's write lock for over 2 s, the first recall of an agent waits that long, answers in full from memory, and keeps nothing in the file, so the next recall opens the same texts.
- The file grows with the words of the texts: 6.8 MB with the index of one agent's 873 texts, against 3.9 MB before.
- A row of `found` whose word is asked for, but which lies past the word's 1,024 newest, is checked only when another word leads to its text.
- The order of texts that one version gave at once, when more of them match equally than are returned, is by whether they are in effect and then by item ID. Before, it was the order of the ledger.
- `show` without a subject still reads all the agent's current entries, which is what it shows.

## Verification

- `packages/repository-knowledge-runtime/test/agent-memory-found-rows.test.ts` compares each answer with a search of every text over 80 changes of texts, conversations, and limits, counts the texts opened, and takes 20 kinds of damage, each also with a new text added before the next search. After each change and each repair, the whole index must equal the one made at once. Of 45 faults planted in the new code one at a time, the tests caught 44. The other, adding a word's texts in another order, changes only the cost.
- The same file locks the rows from another connection at four moments of a first recall, and each answer is whole. On copies with ten times the texts, six agents' first recalls at once, six rounds in turns with the code before, gave the same counts of results and of texts not searched in all 36 pairs.
- [Times before and after](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#an-index-of-words-for-recall), at the size of the owner's store and at ten times what the agent wrote.
- Installed, on 2026-12-31: 0.111.8, which holds this change, against 0.111.7, in turns over three sets of 44 rounds at load averages from 39 to 81. The answers were equal in all 132 rounds. On clones of the store the median went from 576, 1,398, and 1,055 ms to 406, 784, and 516 ms, and the p95 from 1,198, 2,390, and 2,268 ms to 745, 1,583, and 1,425 ms. On the live store the p95 of 0.111.8 was 847, 1,392, and 1,232 ms. The target of 1 s was met in one set of three. Later that day 0.111.9 ran against 0.111.8 in six sets of 44 rounds at load averages from 23 to 50. Both met the target in each, but the p95 of 0.111.9 on the live store was 224 to 998 ms, so one set met it by 2 ms. Over the following day the target was missed: 230 runs of 0.111.9 had a p95 of 3,648 ms, with 233 ms of CPU time at the median, so most of it is waiting, which `pli_8c593a98234a086642e897a7` holds ([times](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#an-index-of-words-for-recall), [the day](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#a-day-of-four-installed-commands)).
