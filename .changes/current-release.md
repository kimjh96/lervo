<!-- lervo-release package="@lervo/cli" version="0.86.0" schema="1" -->

## What's changed

- A result or new work for an agent whose last turn ended beside a running command now starts its next turn at once, instead of waiting for that command to end.
- A turn's end reaches the session host within 10 seconds however slow the work records are, so an idle agent is no longer held as working and gets new work; an agent's result or verdict on its own record is taken from any of its sessions.
- A turn's first Stop lists the living documents its own change left suspect, once, beside reconciliation, and a declaration of current canonical sources is refused while any stay open.
- An approval now covers a rebased copy of the approved commit when the landed merge changes exactly the same lines.
- Commits print the living documents they make suspect without holding them, and lervo knowledge freshness suspects and confirm list and settle those suspicions.
- Decide which merges a lervo work done refusal names with the same held-result rule the work records use.
- Document freshness skips records, reads findings from relation-web suspicions instead of the staleness report, and lint reports unconnected living documents as one warning.
- Leave command-run effects uncommitted: back up their paths, keep the change in the working tree, undo with lervo state restore, and hold the follower's knowledge stage as needs_foreground_upgrade.
- Lervo no longer picks an effort by itself: new agents start at auto, an effort a role chose reads as auto, model-selection roles have no default effort or high floor, and the no-capability JSON runner names an effort only when its caller does
- Let a requester take a result whose merge commit lands the approved commit with lervo work done, as its turn end already does.
- Let an agent's effort be auto: lervo agent model --effort auto stores it, and the agent's hosted sessions launch without an effort so the provider picks its own
- Name in a lervo work done refusal only the merges of the commits that refusal judged.
- Name the parts of terminal skill and artifact retention work in each knowledge cycle's cost record.
- Read a document finding's evidence pages within one knowledge cycle instead of one page per cycle.
- Record the host knowledge resident's heap and resident set size on each cycle line.
- Send an owner rule or memory again when it never reached the model: a hook past its deadline no longer records its delivery, and an observation that finds a delivery missing from the transcript takes it out of the session's delivered set
- Stop context server replacements during hook bursts: warm only the latest checkout and only after ten quiet seconds, never beside a served hook, and name the work still running in each exit line.
- The agent list names each agent's role tier with its model, so the ADE can move an agent to its role's model when the owner chooses Auto effort
- The generated knowledge index no longer lists every file of the repository as a source, so it stays the same size as the repository grows and never reaches the concept size bound; its freshness follows the snapshot it was compiled from
- The next turn names the documents its session left suspect and any summary-set change, repository health reports unchecked changes and a stalled freshness stage, and freshness status lists the summary set with margins.
- Track a contract-stable hook launcher stub that runs the host launcher, and leave hook refreshes uncommitted: lervo upgrade --apply leaves them in the working tree, and the host follower reports them as needs_foreground_upgrade.
- When an agent gives the result of its work from another of its sessions, the session that holds the work is told on its next tool call to stop working on it.
