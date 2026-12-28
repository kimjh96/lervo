<!-- lervo-release package="@lervo/cli" version="0.108.2" schema="1" -->

## What's changed

- A background knowledge cycle that an upgrade interrupts during convergence still reports where convergence stands, with unknown debt shown as unknown.
- A checkout whose store has no history of its workstream, as after `lervo repository node move-history`, now records its workstream file as the first history, so turns there are recorded to the end again. The file is not changed.
- A learned-skill draft that today's private-text check refuses is dropped at once: it is never written as a skill, and it no longer makes a knowledge cycle lose the rest of its practice state.
- A lervo init that fails on the disk leaves a published .lervo in place and keeps its own reason
- Background knowledge maintenance no longer looks at a repository twice because a file's times moved while its content stayed the same.
- Knowledge maintenance goes on a minute after a turn that only prepared stale documents, instead of resting until the repository changes.
- Leave files alone when a knowledge effect fails before its writes stay, so that another process's identical result is kept, and keep a backup that alone holds a file's earlier content
- lervo knowledge lint reads the repository once and keeps its file readings and Git histories, so the next lint reads again only what changed.
- Make a tool hook look at a checkout through Lervo's own copy of its Git index, and record each hook step by how many other hooks ran beside it.
- Print the usage after the code for a wrong command line that used to fail on the missing repository, conversation, or agent first
- Report the same failure code for lervo knowledge proposal in text and under --json, and refuse arguments that plan list, knowledge store, and work list do not take
- Repository health reads only the documents written since its last look at the document links, instead of every document, and says why when it could not keep what it read.
- Stop asking about documents an agent already confirmed while the document and what its confirmation named stay the same.
- Work given with --from none first shows the owner's messages near it, including the message that a near record's parent or reviewed record comes from. None is taken only for the list that was shown.
