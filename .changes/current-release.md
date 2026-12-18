<!-- lervo-release package="@lervo/cli" version="0.102.4" schema="1" -->

## What's changed

- A knowledge query whose preparation passes its deadline now stops at the next stored concept or publication file it would read, instead of reading them all after it has printed.
- A left owner message the app reports as written is judged by its transcript once the app says which turns run; with no turn of its session running and no words in the transcript, its record calls nobody and the owner sees the words.
- lervo knowledge query builds lexical postings only for the terms it searches and reuses every concept sidecar that decodes to plain data, so an unchanged query parses no sidecar YAML again.
- lervo knowledge query prints its usage only for refused arguments; a failure after that is printed as itself, and a locked SQLite store ends with knowledge_query_store_busy, SQLite's extended code, and a retry step
- Say why Git ignored paths were unavailable in the knowledge worker failure line
- Served tool hooks derive each owner rule from its text and profile once per process for the same content hashes, and still read the bytes so a missing or damaged store object reads as unreadable.
- Tool hooks no longer fold every plan event again: a process keeps one plan ledger read per store and folds only the plan events written since, so the memory a served tool hook delivers stops costing about 1.4 s per call.
- When the detached knowledge observer fails after a Stop, for example on an observer slot lock it cannot open, the attention report now shows the failed step, its error code, and how often it failed, until the step succeeds again.
