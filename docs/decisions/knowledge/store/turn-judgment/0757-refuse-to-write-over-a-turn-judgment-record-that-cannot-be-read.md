# ADR-0757: Refuse to write over a turn judgment record that cannot be read

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("The judgment record", "Visible"), [ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md) (the daily report), [ADR-0745](0745-judge-unchecked-turns-while-turns-run.md) (the resident's cycle), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (the record, Visible), [operating attention report contract](../../../../specifications/execution/operating-attention/report-contract.md) (`turn_judgments_unreadable`)
Related: owner rule `rule_71ba2fb394f82b0827829cd2`, [ADR-0753](0753-hold-a-violation-found-after-its-turn-at-the-sessions-next-stop.md)

## Context

The turn judgment record `.lervo/state/knowledge/turn-judgments.json` holds every judgment of the last 7 days (ADR-0738). The attention report, `lervo knowledge rules violations`, the daily report, and every hold read it. Until this decision, one reader turned a record that exists and cannot be read into no judgments, and three paths acted on that empty read (pli_dd2facaf):

- **The writer.** Every write takes the record's lock, reads the record, replaces its own entries, and writes the file back. A record that was not JSON, not schema 1, or held a judgment the reader rejected read as empty, so the next `Stop` wrote a record holding only its own entry and erased the week.
- **One entry.** The reader dropped a single judgment it rejected and kept the rest. A judgment written by a newer CLI, read by an older resident on the same host, was therefore lost at that resident's next write.
- **The daily report.** The resident wrote the previous day's report once. An unreadable record produced a report with no judgments, and the report then read as present, so no later cycle wrote the right one.

Meanwhile the attention report showed no violations and no unchecked turns, as for a quiet day: the owner saw nothing.

The cause: a reader that answers "no judgments" for a record it could not read lets every caller act on an empty record, the writer included.

Review found one more way in. The writer bounded the record by count only, at most 4,000 entries, while the reader refuses a file over 16 MiB. A judgment of 20 or more rules takes about 4.3 KB, so 4,000 of them come to about 17.3 MB: after about five busy days the writer itself would leave a record the next read refuses as `file`, and every judgment would stop. Two limits in different units let the writer produce what the reader rejects.

## Decision

### A record that cannot be read is told apart from an empty one

The reader returns either the judgments or `unreadable` with one reason:

- `file`: the path is not a regular file of at most 16 MiB, or cannot be opened.
- `json`: the text is not JSON.
- `shape`: the value is not a schema 1 record with an `entries` array.
- `entry`: any one entry is not a judgment this CLI reads.

A missing file is an empty record. One unreadable entry makes the whole record unreadable, because a writer that left it out would erase it.

### The writer keeps within what the reader reads

A write keeps the newest 7 days, at most 4,000 entries, and only as many of the newest as fit in 16 MiB as written, the same limit the reader applies; the oldest go first. The writer returns only the turn keys the written record holds, so a caller never marks or holds an entry the record dropped. A record Lervo wrote is therefore never `file` by size, and `file` or `json` mean damage or a file Lervo did not write.

### Nothing writes over it

A write that finds the record unreadable under its lock throws `TurnJudgmentRecordUnreadableError` and writes nothing. Every caller reads the record's state instead of an empty list:

- **First `Stop`.** Its `pending` write fails, so it makes no call and appends a line to `turn-judgment-misses.jsonl`, as when the lock is not free. A record that becomes unreadable after that write is treated the same way.
- **Second `Stop`.** It makes no call and appends the same line.
- **The resident's judgment cycle.** It returns `judgments_unreadable` and makes no call.
- **The daily report.** It returns `judgments_unreadable` and writes no report, so a later cycle writes the day's report once the record reads.
- **`lervo knowledge rules violations` and `lervo knowledge rules report`.** They exit 1 and name the path and the reason.

### The owner repairs it; Lervo does not move it aside

Lervo cannot tell a damaged record from one a newer CLI wrote: both read as `shape` or `entry`. A Lervo that moved the file aside on its own would let an older resident discard a newer CLI's judgments. So Lervo leaves the file untouched and asks the owner. For `shape` or `entry`, the owner first upgrades Lervo on the host with `lervo host upgrade --follow --apply --once`, which installs the newest release once and runs `lervo upgrade` in each registered repository, and restarts each resident the attention report names as `cli_resident_stale`; the owner repairs the file only if the current CLI still cannot read it, and never moves it aside, which would drop the newer judgments. For `file` or `json`, which no CLI writes, the owner repairs the file or moves it aside. Once the path reads or is missing, the next write starts a new record.

### Visible

The attention report shows `turn_judgments_unreadable` (`action_required`, `actionOwner: user`, `requiresUserAction: true`, non-blocking) with the path and the reason. Its instruction says that no turn is judged or recorded until the record reads, and that each `Stop` meanwhile counts as unrecorded. For `shape` or `entry` it says a newer CLI writes such a record, asks for the upgrade first, and says not to move the file aside; for `file` or `json` it asks to repair the file or move it aside. The owner's next step says the same. `rule_compliance_unchecked` counts those `Stop`s. No `owner_rule_violated` or `owner_rule_repeated` item is derived from an empty record.

## Consequences

- A damaged or newer record is kept byte for byte until the owner acts, and the owner sees it at the next attention report.
- While it is unreadable, no turn is judged or held for an owner rule. Each `Stop` is counted as unrecorded, so the gap is visible and never reported as kept (owner rule `rule_71ba2fb394f82b0827829cd2`).
- A busy week keeps fewer than 4,000 judgments when they are large; the oldest of the 7 days go first, as with the count limit.
- A newer CLI's record on a host that still runs an older resident stops that resident's judgments until the resident is upgraded. That is preferred over losing the newer judgments.
