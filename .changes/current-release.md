<!-- lervo-release package="@lervo/cli" version="0.97.3" schema="1" -->

## What's changed

- A --learned lesson named only by its paths no longer replaces an existing lesson; the command shows that lesson and asks for a subject
- A first Stop judges only its own turn, so its owner-rule judgment fits the hook time; the knowledge resident judges the session's earlier unchecked turns, and the next Stop holds what it confirms.
- A line saying a turn end, stop, or message was not saved now waits on disk until an app takes it, so a core exit or a closed link no longer drops it
- Knowledge collections carry the verified execution-event window forward with their anchor, so Stop, terminal status, and attention read only the events appended since instead of re-reading the window.
- Owner-rule denials read a CLI call's operands as files it writes only for commands that write local files, aliases, and extensions, so a repository named to a settings or check command no longer refuses the next lervo statement
- Reverse header repair (ADR-0805) now also writes Amended by lines into specifications an ADR amends, and into documents already past the documentation bound, so their missing back-links settle.
- The pre-commit knowledge gate ends its freshness check 1.5 s into its process, inside the hook's 2 s watchdog, and records a miss as deadline_exceeded; a gate the watchdog stops shows only in the failed-open marker, not as a shell Terminated line.
- The resident now runs each background verification suite while it holds one of the host check slots, so a loaded host delays the suite instead of failing it.
- Under store authority, ADR-0631 reverse header repair now runs in the knowledge store view and becomes a document proposal, instead of stopping at the view's detached HEAD.
