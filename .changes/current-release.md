<!-- lervo-release package="@lervo/cli" version="0.105.17" schema="1" -->

## What's changed

- A project with no knowledge files can move its knowledge to the Lervo store.
- A turn that ends while a merge waits for its commit no longer counts the files the merge brought in as the turn's own changes.
- After its comparison state was started again, Lervo says so even when the first step is a commit, still shows known decision differences in a checkout Git cannot compare with the default branch, and no longer loses a request when two processes replace the unusable state at once.
- Close document changes the background check lost or dropped, only after a check from the last commit that left none unchecked
- Compare each new decision record with the older ones, tell the agent that wrote it about undeclared differences, and name merged ones in the older record.
- Judge the agent's words at each tool call against every owner rule about words, and name the error when a Git hook's check fails
- Knowledge maintenance that commits nothing keeps running when a checkout is on a feature branch or its base branch holds the owner's own unpushed commits; only steps that commit wait.
- Lervo no longer starts another turn for a record whose handed-over program or landing wait still runs, when the only news is the agent's own move.
- Name every kept save even when the record in one kept-save folder cannot be opened.
- Refreshing generated knowledge files no longer leaves a 30-day backup copy, and other generated refreshes now name their undo
- Remove the folder that a killed knowledge write left while preparing, and list only the save itself in a kept-save folder.
- Show whether the owner rules for every reply reached the model.
- Write a missing back link again when the knowledge store view that held it was removed before its harvest, finish a line an interrupted step left, and report a refused event instead of hiding it.
