# ADR-1039: Leave a source shown only in cut lines possibly read

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0874](../0874-count-a-selected-source-as-read-when-a-call-showed-its-lines.md) (a result line that cuts a source line short)
Related: [context reference and turn evidence](../../../../specifications/execution/events-and-privacy/terminal-observations/context-reference-and-turn-evidence.md), pli_e7204d89f8833311fb220893

## Context

ADR-0874 matches a result line with a source line only when the result line ends with the whole source line. A command that cuts long lines short, such as `cut -c1-300`, returns a line that ends in the middle of the source line. That line matched nothing, so a document read this way counted as not read, and the turn as having missed it. The agent did see most of the text.

Orin found this in review. Over the 2,201 repository documents, `cut -c1-300` left 231 neither read nor possibly read, `cut -c1-200` left 471, and `cut -c1-600` left 12.

## Decision

- **Cut line.** A result line whose end, at least 20 characters of it, is the beginning of a longer counted source line is that line cut short. A line-number or path prefix keeps the match, as in ADR-0874. The call's words are not parsed.
- **Run.** A cut line carries the source's run on. A run that reaches ADR-0874's length only with cut lines leaves the source `possibly shown`: `unknown` for the governance check, never `missed`, and not `loaded`.
- **Read.** What counts as a read does not change. Whole lines count only with whole lines before them, and a cut line never makes the lines after it the source's own text. A line that repeats its own beginning, such as a table's rule, ends in the middle of itself too; it counts as the whole line it is. When a whole line comes again cut short, its whole run stays.
- **Other sources.** A cut line does not end another source's run, because its text may be something else.

## Rejected alternatives

- **Count a run with cut lines as a read.** Part of each line never came back, so the record would claim more than was shown. Letting whole lines after a cut line count as the source's own also raised reads of other documents: from 0 to 2 with `cut -c1-300`, and from 19 to 22 over 20-line parts cut at 300.
- **Match any part of a source line.** A search that prints a phrase would then match, and cut lines are recognised without it.

## Consequences

- With `cut -c1-300`, `-c1-200`, `-c1-600`, and `cat -n | cut -c1-300`, no document is left neither read nor possibly read (231, 471, 12, and 251 before). The number read is the same in all 8 compared scenes, and so is the number of other documents counted as read. Partial reads keep their count too: windows of 4, 8, 12, and 30 lines from every line of 2,202 documents, plain and with every other line repeated cut short (108,380 windows in each of 8 scenes), lose no read and gain none.
- Slightly more other documents are possibly shown: 191 to 207 pairs with `cut -c1-300`, and 191 to 204 when each document is printed whole.
- This explains little of the documents counted as missed. On 2026-12-26, 114 kept turns of this repository had a governing source, with 422 misses. The transcripts of 47 of those turns, with 152 misses, are still on disk. Replaying them changes at most 13 of the 152, whether or not the source governed the turn or came before its edit. The other 67 turns, with 270 misses, belong to 4 sessions whose transcripts are gone, so their share is unknown.
- The comparison costs more at `Stop`. Over the same 47 turns, in 3 rounds from source, it took p50 1.5 to 2.0 ms of CPU before and 4.4 to 5.0 ms after, p95 4.5 to 6.8 ms before and 11.6 to 16.8 ms after, and at most 23.7 ms. Not measured in the installed product.
- A fall in misses after this record is partly a change in counting. A comparison across it must state that share.

## Verification

- **Tests.** `terminal-turn-shown-text.test.ts` covers cut lines with and without prefixes, mixed with whole lines, too few, out of order, too short, going on differently, ending in the middle of itself, and repeated after its whole line. `terminal-turn-reads.test.ts` covers a `cut` call kept apart from a read.
- **Installed day.** On the first full UTC day after a release that carries this record, count `missedCount` and the turns with `null`, with their denominator.
