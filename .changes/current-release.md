<!-- lervo-release package="@lervo/cli" version="0.98.0" schema="1" -->

## What's changed

- A --learned lesson named only by its paths no longer replaces an existing lesson; the command shows that lesson and asks for a subject
- A commit's document freshness check no longer records the commit as staged_paths_unavailable whenever less than a second of the gate's time was left; the time left given to git is now a whole number of milliseconds.
- A conversation that has a branch checked out under its own name may push it while another only tracks it under another name; the tracker is refused, naming the first. Before, each refused the other.
- A first Stop judges only its own turn, so its owner-rule judgment fits the hook time; the knowledge resident judges the session's earlier unchecked turns, and the next Stop holds what it confirms.
- A knowledge collection extends the carried execution-event window from the event its header names, so a collection that wrote only the anchor no longer makes the next Stop, terminal status, or attention read the whole window again.
- A line saying a turn end, stop, or message was not saved now waits on disk until an app takes it, so a core exit or a closed link no longer drops it
- A new lervo process, such as each Git-hook knowledge gate, folds the knowledge store's ledger on from a fold kept beside the store instead of from its first event, and the CLI turns on Node's compile cache; on a loaded host the gate's CPU time fell from about 1.0 s to 0.6 s.
- A record lands only by a push that reached its remote and was not already on the default branch, reads earlier claims in the order they were claimed, and calls each landing once.
- A served Stop frees its context-server or lane slot while its turn judgment's model calls run, and hands its answer to the server, which writes it when the judgment ends.
- Keep the owner's long messages for quoting, up to 192 KiB each, and show in attention how many were too long to keep or to assess, with their size.
- Knowledge collections carry the verified execution-event window forward with their anchor, so Stop, terminal status, and attention read only the events appended since instead of re-reading the window.
- Knowledge convergence retention now retires the private checkouts convergence made in the store view, and state prune leaves the view to its lifecycle.
- Let rule intake take a rule's content from cited canonical document sections, record each section's hash, and judge the rule again when a cited section changes.
- Owner-rule denials no longer read command text, so calls like node -e or sed -i are no longer refused, and the turn judge reads each tool call as written, so a review or title set by any program is judged by the rule's words.
- Owner-rule denials read a CLI call's operands as files it writes only for commands that write local files, aliases, and extensions, so a repository named to a settings or check command no longer refuses the next lervo statement
- Reverse header repair (ADR-0805) now also writes Amended by lines into specifications an ADR amends, and into documents already past the documentation bound, so their missing back-links settle.
- The knowledge worker no longer reads the whole repository each busy cycle for a held-item review it cannot run: the review checks whether any held item can be due first, and reads the instruction catalog only once its provider call is admitted.
- The pre-commit knowledge gate ends its freshness check 1.5 s into its process, inside the hook's 2 s watchdog, and records a miss as deadline_exceeded; a gate the watchdog stops shows only in the failed-open marker, not as a shell Terminated line.
- The resident now runs each background verification suite while it holds one of the host check slots, so a loaded host delays the suite instead of failing it.
- Under store authority, ADR-0631 reverse header repair now runs in the knowledge store view and becomes a document proposal, instead of stopping at the view's detached HEAD.
- While team turns run, background knowledge runs one provider call at a time with no 15-minute spacing, so normalization and review keep advancing during a working day.
