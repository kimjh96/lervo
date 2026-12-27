<!-- lervo-release package="@lervo/cli" version="0.106.8" schema="1" -->

## What's changed

- A commit, push, or merge of an AI session whose launch records do not read is now refused with a code and the next step instead of running unchecked.
- An assignment claim whose owner-rule check cannot finish is now refused with its code and next step instead of going ahead unchecked.
- Answer over the core link what adding a project did with its provider hooks, and undo it there with project.hooks.undo.
- Keep the list of conversations open in app versions through 0.27.24 when the core gains a command: names added since then travel in a list of their own
- lervo hook times now shows where the time of a tool hook's run went: per handler and per band of the run's time, the mean time of each named step and the time in no named step.
- Owner orders that agents must follow each time are kept as rules, also about one screen, and a choice that settles how one thing looks is not made a rule
- Record whether a rule delivery went to the session's own context or to a subagent's, and say how a broken rule had reached the session without counting what only a subagent received
- Say with a code that an exited session's changes were not checked when Lervo has no check for its provider, instead of ending as if there was nothing to check.
- Undo a finished effect only after its owner hold is recorded, finish an undo that was cut off when it runs again, and refuse a finished one with backup_already_restored.
