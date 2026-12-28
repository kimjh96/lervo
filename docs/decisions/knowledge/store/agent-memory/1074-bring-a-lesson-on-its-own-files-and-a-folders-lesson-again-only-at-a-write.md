# ADR-1074: Bring a lesson on its own files, and a folder's lesson again only at a write

Status: `accepted`
Accepted: 2026-12-28 by the acting product owner (pli_9c916e85)
Decision date: 2026-12-28
Amends: [ADR-0726](../0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (which files a large change's lesson is delivered on, and how often a text comes), [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md) (which lessons come first in a call's room)

## Context

The owner asked on 2026-12-28 why context fills and compacts faster, and to fix the cause without losing what works. Between 2026-12-21 and 12-28 the memory text beside tool calls grew from about 59 to 596 tokens per request.

A lesson holds at most 16 paths. A lesson from a larger change kept the folders of its files instead, so it came with every file in them: a change of 40 files under `apps/cli/src/` made its lesson one on the 1,171 files there. On 12-28, in one agent's deliveries, 73% of the memory text (1,248,746 characters) matched only a folder above the file and 20% the file itself. Each compaction also empties the delivered set, so the same folder lessons came back with the next look: 88 to 90% of the text on 12-25 to 12-28 had already reached the same session.

Two other parts of the growth are not this decision's. Command results per request rose with the change of model on 12-22: all seven sessions that held both models show 2.2 to 4.1 times the characters per command, and Lervo's own commands are under 10% of the results. Reading again after compaction follows how often a session compacts, which [ADR-1055](../../../execution/providers/resource-limits/1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md) and pli_3e3aa759 own: on 12-28, 6% of what a session read was already in the same context, both under Claude's own limit and under the old one, while 29% and 49% had been read before an earlier compaction.

## Decision

1. **A lesson keeps its files.** `scope.files` holds the exact files, 1 to 512, when they are more than `scope.paths` holds. The files then decide what the lesson is delivered on; the folders in `paths` stay for a CLI that does not know the field. A change of more than 512 files keeps its folders alone, and the command that keeps the lesson says so.
2. **Older lessons get theirs once.** The knowledge resident reads the commit each review or check lesson rests on and adds its files. A lesson whose commit Git cannot read, or whose files do not cover its folders, stays as it was: nothing is narrowed on a guess.
3. **An agent's own lesson on a folder comes with the first look inside it, once per session.** After a compaction another read does not bring it again; a write there does. A changed text counts as new. What a review or a check said, and a lesson on the very file, still come again at the next look after a compaction.
4. **The closest comes first.** In a call's room, lessons on the file itself go before those on a folder above it, and among each what was judged goes first.
5. **A commit brings the lessons on what it takes**, and so do files a look at the checkout found. Until now those brought rules only, so a file written by a program could be committed before its lesson came.

No text is cut, and no limit on a call's room changes.

## Alternatives

- **Raise the bound of 16 paths.** An installed CLI refuses an entry with more, so the lesson would vanish there until every process is upgraded.
- **Bring folder lessons only at a proven write.** On the three days replayed below it lost 2 of 42, 2 of 93, and 6 of 72 lessons that agents said had changed their work.
- **Never repeat a text after a compaction.** The summary does not promise to keep it, and repeated mistakes are the outcome lessons exist for.
- **Resolve an agent's own folder lessons to files as well.** An agent may name a folder on purpose. It lost 8 of 93 used lessons on 12-27 and 6 of 72 on 12-28.

## Consequences

EVIDENCE_TABLE

- The seven-day measure of [ADR-0895](0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md) still reads `scope.paths`, so its baseline does not move with this change.
- An older CLI keeps `scope.files` when it reads an entry and delivers on the folders, as before. When two writers' texts are kept beside each other, the shared version falls back to folders.

## Verification

TESTS

Not measured: the installed product. The day after a release holds this, the characters per request, the used lessons, and the share of repeated mistakes are read again under pli_97886bde.
