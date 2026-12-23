<!-- lervo-release package="@lervo/cli" version="0.105.11" schema="1" -->

## What's changed

- `lervo work ask` needs `--question <text>`, or `--to owner --title <text>`, and changes nothing without it. The asked agent reads the question in its list, its turn, and its call, and the owner's list shows it. Asking an open question again updates its words.
- A start holds deliveries again when an earlier start could not read some of a project's old answers, so an agent never gets work before those answers are moved.
- A turn's end no longer looks through every kept words file, and settling cut-off turns reads each session once for a repository
- Knowledge maintenance no longer stops when a repository's own check runs lervo knowledge lint: the check no longer waits for the change it verifies, and a stopped stage names its cause.
- Knowledge queries name every recommended document left without exact text, with the reason and sizes, instead of leaving it out silently.
- Knowledge refreshes no longer pile up full copies in .lervo/data/backups: a backup keeps only what the change replaced, and every announced undo still works
- Let turn ends and messages go on at a core start while repositories whose old records moved before are only looked at again
- Rebind the instruction bridge record when a canonical integration rewrites AGENTS.md or CLAUDE.md
- Retry a document cross-check whose provider call failed with its full budget, instead of rejecting the edit
- Reuse a stored normalization or review answer when the login shell reports another PATH for the same provider file, so a batch that needs two turns finishes instead of asking again.
