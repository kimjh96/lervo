# ADR-1108: Give the documents nothing links to somebody

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1088](1088-ask-the-turn-that-leaves-a-document-unlinked-to-link-it.md) (who is asked about a document that was unlinked before any turn was asked, and where the reason for standing alone is kept), [ADR-0551](0551-measure-the-document-link-web-deterministically.md) (an unlinked document is a gap)
Related: [ADR-0726](../../store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (records that Lervo requests), [ADR-0765](../../../coordination/work-records/0765-let-the-owners-delegate-act-on-what-the-owner-holds.md) (the owner's delegate), [ADR-1110](../../maintenance/cycle-observation/1110-refresh-repository-health-in-a-process-of-its-own.md) (the process that writes the web the resident then reads)
Work record: `pli_e37062bf`

## Context

ADR-1088 asks the turn that leaves a document unlinked. A document that was unlinked before, and that nobody writes again, reaches nobody. On 2026-12-29 the installed CLI 0.111.2 counted 33 of 438 current documents in `argo`, 32 of 310 in `shiflo`, and none in `lervo` or `axli`. The number in `argo` and `shiflo` had not moved since ADR-1088 was installed. Three things kept it there:

- **Nobody was asked.** Only a turn that writes such a document gets the question.
- **Health hid it or named the wrong handler.** The line appeared only beside a broken link, so `shiflo` showed nothing. Where it appeared, it named the freshness cycle, which does nothing about links.
- **A reason to stand alone was lost.** The agent gave it in an answer, so the next one to look would ask again.

## Decision

1. **A project with an owner's delegate gets a record.** The resident opens one work record, with Lervo as requester, for the delegate of ADR-0765 in the conversation it last started. The record asks about at most 8 documents. Lervo closes it once each of them is linked, retired, or has a reason to stand alone, as the main checkout shows it.
2. **A project without one is asked at a turn end.** The first `Stop` of a managed turn that changed a file there also names at most 4 documents, after the turn's own findings. This holds too when the delegate has no conversation left, and in a repository whose readers may not know Lervo as a requester (event schema below 24).
3. **One question a day.** Either route asks at most once in 24 hours, and never while a record is open. Documents nobody was asked about come first, in path order, then those asked about the longest ago. So 33 documents take five records over at least five days, and 32 take at least eight turn ends.
4. **A reason is kept, and ends the question.** `lervo knowledge unlinked alone <path> --reason <text>` keeps it. Neither this question nor that of ADR-1088 names the document again until another document links it in the main checkout. A document that already linked it there when the reason was given does not count: a branch may have taken that link and not landed. `lervo knowledge unlinked` lists the documents of the open record, those that wait, and those that stand alone with their reasons. The record names that command, because its own text has no room for eight paths.
5. **A result has a day to land.** When the worker says that it is done and a document of the batch is still open 24 hours later, the record goes back to it.
6. **Health says how many and who.** A document without a reason is a gap. Its line has the count, how many stand alone for a reason, and who is asked: the record, the delegate, the turn ends, nobody yet, or unknown with its code.

The answers of ADR-1088 stay the same three, chosen for each document, and Lervo still writes no link.

The resident looks once the refresh of ADR-1110 has ended, because that process writes the link web. The look itself stays in the resident, which holds the store that work records go to. After a refresh that failed or that a stop ended, it does not look.

`packages/repository-knowledge/src/document-unlinked-backlog.ts` owns the choice of a batch, `packages/repository-knowledge/src/document-unlinked-backlog-store.ts` its state, `packages/repository-knowledge-runtime/src/unlinked-document-work.ts` the record, `apps/cli/src/repository-health-unlinked.ts` the line, and `apps/cli/src/resident-health-refresh.ts` when the resident looks.

## Rejected

- **Give it to the Knowledge Steward or its workers.** They are Lervo's own agents and exist in a project without a team, so they were looked at first. They run structured background calls and have no session or conversation, so a work record cannot name one. A background call could only write the link itself, which ADR-1088 rejects.
- **Open one record for all of them.** Thirty documents with the pages around them would fill one agent's context at once. The bound of 8 is the number that a notice of ADR-1088 already lists.
- **Name them at every turn end.** Each question costs a turn at least one more model step.
- **Put the reason in the document.** It would change a user-owned file for Lervo's bookkeeping.

## Limits

- A project that nobody works in is asked nothing. `shiflo` had no turn between the installation of 0.111.1 and 2026-12-29, so its number falls only once somebody works there.
- The resident of the host chooses the route. While none runs, no record opens and the route stays what it was; a project that no resident ever looked at shows "nobody is asked yet".
- A turn end asks only about documents that are unlinked both in the main checkout and in its own.
- The names of a turn end are marked as asked before the block is sent. When the hook is cut off in between, they wait for their next round.
- When a turn end cannot look, the turn is not held for that. Its hook says `unlinked_backlog_not_asked` with the failure on its error output, and health shows a state that cannot be read.
- A reason is kept by path. When a document is removed and another one appears at its path within 30 days, the new one inherits the reason and nobody is asked about it.
- A main checkout that is behind its remote can receive, after a reason was given, a link that the branch had already taken. The reason then ends and the document is asked about again.
- When the main checkout visits the branch that gave a reason and goes back before that branch lands, the resident takes the old link for a new one. The reason ends, and the document is asked about again after the branch lands.
- When the state could not be written after a record was opened, the next look that has a document to ask about takes that record up. If every document is settled before then, the record stays open until a new one is unlinked.
- A turn end that asks while the resident is changing the route to a record can put two questions on one day.
- A reason lives in this host's private state. A second host, or a lost state, asks again.
- Whether agents link, retire, or explain what they are asked about is unknown until the installed product has run it.

## State, privacy, and failure meaning

`.lervo/state/knowledge/freshness-suspicions/unlinked.json` holds repository paths, times, the open record's identifier, the route, a failure code, and the reasons, each at most 240 characters. It holds no document text. A time asked is dropped once the document is no longer unlinked, a reason once a document links it. Beside a reason stand the paths of the documents that linked its document in the main checkout when it was given; they go once that checkout shows the document unlinked. A reason that a branch gave, for a document that the main checkout does not hold or still links, is dropped after 30 days.

- A file that cannot be read is unknown, never empty. Health and the command name it `unlinked_backlog_read_failed`, or `unlinked_backlog_content_invalid` when it is damaged. The next write of a damaged one keeps the old bytes as `unlinked.damaged-<inode>.json`.
- When the state cannot be read now, the resident's look ends before it opens, closes, or hands over any record. A damaged state counts as lost.
- When the resident's look fails, `failure` keeps its code until one finishes, health shows it, and the resident reports it as `health_refresh`.
- When the state is lost under an open record, the record asks about the next documents.
- No event is added. The record's changes are the `plan.work.changed` events of every work record.

## Verification

- `packages/repository-knowledge/test/document-unlinked-backlog.test.ts` covers the turn end: the bound, the day between two questions, the order, the three routes, a kept reason, one that a branch gave before it landed, and a damaged state.
- `packages/repository-knowledge-runtime/test/unlinked-document-work.test.ts` covers the record: opening, closing by links and reasons, the next batch, a result that did not settle it, a project without a delegate, older readers, a worker that is gone, a lost state, one that cannot be read, and a look that fails.
- `apps/cli/test/resident-health-refresh.test.ts` covers when the resident looks: after the refresh, and not after one that failed or was stopped.
- `apps/cli/test/knowledge-unlinked-command.test.ts` covers the command, `apps/cli/test/repository-health-projection.test.ts` the line, and `apps/cli/test/terminal-freshness-turn-end.test.ts` what the hook says when the look fails.
