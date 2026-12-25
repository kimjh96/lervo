<!-- lervo-release package="@lervo/cli" version="0.106.0" schema="1" -->

## What's changed

- A session another session host runs counts as running, so an agent no longer gets a second session beside it and its transcript stays.
- A turn the core gave whose end was lost with its output is judged once as cut off when the app says so, and the agent gets its next work in the same session.
- Each turn is now judged against the agent's own instructions beside your rules, and the daily report counts how often each agent broke them.
- Hold a project's move to the Lervo store when its clone is cut to a shallow one while Lervo reads which knowledge files the base branch deleted, so a dropped record no longer comes back
- Show, for each owner rule, which of the owner's words the independent check compared with which part of the rule and how it judged them, also when it agreed.
- Showing a replaced or retired owner rule now says that it ended, why, and which rule replaced it, instead of saying it stays in force.
- The conversation list no longer waits on Git to list every worktree of every project, so the app's start screen gets its conversations sooner on a Mac with many worktrees.
- The daily owner rule report's CI runs are read outside the knowledge cycle, so other repositories no longer wait for GitHub's answers, and a failed read keeps its reason.
- The knowledge store move takes normalization and lineage records Lervo wrote and nobody committed from the checkout, so they no longer hold the move; owner rules and edited records still do.
