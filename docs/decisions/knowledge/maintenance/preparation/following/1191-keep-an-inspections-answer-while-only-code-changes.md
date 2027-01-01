# ADR-1191: Keep an inspection's answer while only code changes

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1165](../../../../operations/trace/1165-name-the-moment-a-recorded-knowledge-lifecycle-describes.md) (an entry is current for other bytes of code files too)
Amends: [ADR-0923](../../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (which entries count as current)
Amends: [ADR-0356](../../../../operations/trace/0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (what an exact match compares, and that the entry holds paths)
Related: [ADR-1150](../1150-answer-whether-structural-knowledge-is-current-without-making-it.md), [ADR-1177](1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md), [ADR-1180](1180-name-all-generated-knowledge-in-a-recorded-lifecycles-moment.md)
Work record: `pli_0193ddcb9193fdae2f8cce04`

## Context

An inspection of the knowledge lifecycle runs five steps: the scan, the document layout, the structural knowledge, the normalization, and the lint. A recorded result was taken for the present one only while every file held the same bytes. An agent that edits code changes the bytes all day, so each look after an edit ran all five steps. Each step costs more as the repository grows, although the edit is one file.

Most of those runs found what the one before had found. The steps read documents, instructions, configuration, and the state that Lervo generated. The text of a code file reaches the answer in four ways:

1. **The generated knowledge.** Its inventory holds the hash of every source. While that inventory is of the present sources, any edit makes the knowledge one to write again (`repository_knowledge_ready`), and the lint checks the files of that generation.
2. **A document that waits to be moved.** The layout plan rewrites its name in every file, code included, and stops at code that it cannot parse then.
3. **Code in a folder of documents.** The scan admits such a file as a document, so its size can decide whether the scan covers all documents.
4. **A settled answer about a document.** A review that found a document still right holds while the files it rests on, mostly code, are as HEAD and the review had them. An edit of one takes the answer away, and the document is stale again until the text is put back.

## Decision

1. A recorded entry has a second name, `apartFromCode`. It holds a hash over all paths and over the bytes of every file but plain code. The entry is current when either name is the present one, and everything else that a moment names (ADR-1165) still has to agree (`namesFiles` in `apps/cli/src/terminal-knowledge-lifecycle-cache.ts`). No step runs then, so no step needs a cache of its own for this case.
2. Plain code is a file whose extension says so, outside `.lervo/`, and no artifact of an agent, such as a script of a skill (`codeReadByPathAlone` in `packages/repository-knowledge/src/answer-apart-from-code.ts`). A path that comes, goes, or is renamed changes the hash.
3. The entry lists the code files whose bytes count all the same: those in a folder of documents, at most 64. With more, it has no second name.
4. When the inspection found the generated knowledge to be of other sources, the entry keeps what shows that. A difference besides code needs nothing more, because no edit of code undoes it. Otherwise it keeps one code file with the hash that the inventory holds. The entry stands while that file holds anything else, and ends when somebody puts the earlier text back.
5. The entry keeps a digest of the settled answers that held (`workingFreshnessAnswersDigest` in `packages/repository-knowledge/src/document-freshness-assessment-working-state.ts`), and it stands only while the same answers hold. A further edit of a file whose answer is gone already takes nothing away, so the entry stands over it. When the answers cannot be read, the entry does not stand.
6. The entry has no second name when some code could change its answer in a way that these parts do not show:
   - the generated knowledge is of the present sources, or its inventory does not say what it is of;
   - a document waits to be moved;
   - a file of any generation is not as Lervo wrote it, since the lint would report it once that generation is of the present sources again (`everyGeneratedOutputHolds` in `packages/repository-knowledge/src/generated-output-lint.ts`).
7. A failure to tell the second name is not taken for "none". The recording then says `not_recorded` with the code of the failure, and attention shows it as it shows the others.

HEAD stays in the name of the entry, because the staleness of documents reads the history. The gates at the end of a declared turn ask without HEAD, as before.

### Alternatives

- **A kept answer for each step.** Rejected for this case. Four more caches would each need a name and a rule for when it goes, and every one of them would be read to find the same whole answer.
- **Follow what a code file says.** Rejected: only a plan that moves a document reads it, and then nearly any text could matter.
- **Count the bytes of every file that a settled answer rests on.** Rejected: an answer can rest on a folder. The 10 answers in the owner's checkout of this repository rested on 444 code files, and each edit of one would have ended the entry.
- **Leave out tests, schemas, and configuration by kind.** Not done for configuration: some of it decides what a scan reads. Tests and schemas written in code are code by their extension.

## The stored entry

The second name is part of `.lervo/state/terminal-integration/knowledge-lifecycle-cache.json`. No file is added. The whole entry may hold 64 KiB, as before. In the two measured clones it took 1,956 and 2,062 bytes. Each recording replaces it, and `lervo state reset` removes it with the other rebuildable state. An earlier release ignores the field and takes the entry by its own rule, for its exact files.

## Measurements

CPU time in ms of a fresh process that records the lifecycle after an edit of one code file. Two clones: this repository at `54510c7811` with 8,213 files (1,742 Markdown files), and the same with a twin beside most files, 14,770 files (3,477). In both the leaf limit of the document layout was raised to 64, so both give the same answer. The generated knowledge was of an earlier text. Source bundles, three rounds with the builds in turn, load average 25 to 33: medians, with the lowest and highest.

| Whole recording | 8,213 files         | 14,770 files        |
| --------------- | ------------------- | ------------------- |
| Before          | 2,859 (2,859–2,966) | 3,623 (3,528–3,770) |
| After           | 300 (278–316)       | 478 (409–501)       |

Before, by step, one after another in one process (three rounds, load 25). After, none of them runs:

| Step          | 8,213 files   | 14,770 files  |
| ------------- | ------------- | ------------- |
| Scan          | 653 (629–663) | 864 (839–872) |
| Layout        | 839 (807–919) | 838 (829–866) |
| Structure     | 32 (30–33)    | 48 (46–49)    |
| Normalization | 614 (600–652) | 663 (652–680) |
| Lint          | 400 (386–444) | 475 (471–530) |

What is left after the change grows still: the capture of the repository, which lists and stats every file (367 to 551 in a process that also starts it), and the second name, which walks the list of files (11 to 22). The stamps of the generated knowledge and the other inputs outside the revision took 11 and 9.

Neither clone held a settled answer. Where one is held, a look that takes the entry by its second name also asks Git for the changed files (70 to 150 ms of CPU time in the smaller clone and 100 to 320 in the larger, three calls each at a load of 30). It also proves each answer from the recorded history. In the owner's checkout of this repository, with 10 settled answers, the first look of a process took 53 to 60 ms of its own CPU time for that, beside Git (three runs, load 31 to 41).

The installed release was not measured, so its effect is unknown.

## Limits

These are known defects, not accepted costs. Each has an open record.

- The capture, the stamps, the second name, and the question to Git about settled answers cost more with more files (`pli_c72fbe3de88bed5af6e30aac`). [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md#why-every-file-is-still-looked-at) says why the look at every file is not replaced by the file monitor.
- While every file holds the bytes of the entry, the settled answers are not looked at. A change that only Git sees, such as `chmod +x` or `git rm --cached`, can end or return such an answer, and the entry then names the wrong stale documents until the next change. Release 0.111.10 did the same (`pli_cda420a8fe8548c63a9b92b4`).
- The first edit of code after the knowledge was generated from the present sources still inspects in full, once for each generation. So does each edit while a document waits to be moved, as in one of the owner's repositories with 14 such documents (`pli_8914a156178cf1d7e9d2679e`).
- An edit of a document and a commit still inspect in full (`pli_05c60cfbc14594f4bd19c8f6`).
- A repository whose `README.md` or `AGENTS.md` Lervo generated makes the whole structural plan each time (ADR-1150), so it gets no second name (`pli_8914a156178cf1d7e9d2679e`).

A warning of `lervo knowledge lint` can depend on code, such as a citation that no longer fits. An inspection takes no such warning, and the command itself always lints.

## Failure and privacy

No event is added. The entry now holds repository-relative paths of at most 65 code files, one content hash, and the digest of the settled answers. It stays local rebuildable state, and it holds no text of a file. A damaged second name makes the whole entry invalid, which is a miss.

## Verification

- `apps/cli/test/recorded-lifecycle-over-code.test.ts` records, changes one input, and compares what the entry says with an inspection that reads every file. It does so where the entrypoint waits for its routes, where nothing was generated, and where the generated knowledge is of an earlier code file or of an earlier document. Five edits of code keep the entry, and ten other changes end it. It also puts the text back that the knowledge was generated from, breaks a generated file, cuts the inventory off, lets a document wait to be moved, puts 65 code files among the documents, damages the entry, reads it from a linked worktree, and writes a document through a handle that stays open.
- `apps/cli/test/recorded-lifecycle-settled-answers.test.ts` does the same where reviews settled two documents, one that rests on a file and one on a folder. It edits the code after the recording, puts it back after another one, edits a file whose answer is gone already, and reads the entry from a linked worktree. The first version of this decision missed this way, and an adversarial review found it.
- `packages/repository-knowledge/test/answer-apart-from-code.test.ts`: no code is left out where nothing shows that the generated knowledge is of other sources, or where its inventory does not say. The bytes of a document, of a skill's script, and of a script in `.lervo` always count. An entry does not stand while the settled answers cannot be read.
- `packages/repository-knowledge/test/structural-currency.test.ts`: only an answer that needed no plan says that the knowledge is of other sources.
