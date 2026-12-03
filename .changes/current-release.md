<!-- lervo-release package="@lervo/cli" version="0.81.0" schema="1" -->

## What's changed

- A rule from older owner words no longer replaces one the owner stated since; it is held instead, and a rule's source names no number for app messages no longer kept
- A write check waits up to 3 seconds for a busy lock instead of giving up almost at once
- Agent memory comes from work records and plan closes, and no AI reads an agent's turn
- An agent is no longer woken again for a captured commitment while the record of its unfinished turn still waits to be stored
- Background knowledge no longer stops when one stage runs two tasks on the same input
- Carry the messages with which Lervo starts an agent's turn in the app, and hears what became of it, in the core link contract
- Define the sentence a Lervo notice can carry for an app that does not know its code.
- Keep work an agent gives out after finishing its own under that record, so it never goes to anyone above; show a requester each result its turn did not show; list work of closed conversations for the owner.
- Knowledge upkeep no longer stops when an owner rule is replaced: a stage is only stopped by what it wrote, a stop names its file, and it is tried again once that file or the knowledge list changes
- lervo agent memory promote makes a rule only from the message the owner sent in the app, never from a memory's wording or a team lesson
- Lervo asks GitHub nothing about agents' work or memory, and a pull request proves and closes nothing. It never refuses the end of a turn for work an agent holds, and a captured commitment wakes no one.
- lervo knowledge instruction retire retires a rule the knowledge store holds, and the rule list leaves out retired rules
- lervo knowledge instruction retire takes an owner rule out of force only with the owner's quoted app words that an independent check agrees end it, or a yes typed at a terminal
- lervo knowledge rules audit lists every owner rule with who said its sentences, or that this Mac keeps no source for it, and takes nothing back
- lervo knowledge rules show says who said each sentence of a rule: the owner's app message, the reply the owner answered, or an agent's checked wording, kept only on this Mac
- Lervo puts back an owner rule file changed without the owner's words past the commit gate, in its own commit, and tells the owner after the fact
- Let `lervo work return --commit` name a fix's commit, so a second send-back of new work stays with its worker instead of going one step up.
- Migrate a repository's knowledge from its own unpushed main: plan from it, clean up and restore with local commits, and offer the owner's link fixes as one proposal item.
- Move old commitments, owed answers and held messages into work records when the core starts, without starting a turn, and stop recording work the AI only guessed
- Only a changed work record calls an agent, not a name in a message. `lervo workspace send` is removed: use `lervo work assign`. `lervo workspace start --started-by` needs `--done-when`. The core upgrades every repository when it starts.
- Open knowledge store migration: a restore resumes after any interruption, keeps rules stated meanwhile, and survives later edits to the files the cleanup changed; two processes writing the store at once lose neither rule
- Owner rules come only from words the owner sent in the app: unnumbered queued turns are never assessed, a rule an agent records must quote those words, and an unconfirmed rule is held thirty days, not dropped
- Record which @Name mentions of an agent's turn a work record backs, and tell the ADE with a silent work_mentions line; the room asks agents to name whom they hand work to.
- Rooms: each message an agent receives from a teammate says when it was sent, and that a newer message from the same sender holds where they conflict.
- Tell a running agent at its next tool call when somebody else dropped, put aside, closed, handed on, or stopped the work its turn is for.
- Tell an agent's next turn when an @Name in its last words called nobody because no open work record links them.
- The commit gate holds an AI session's commit that adds, changes, or deletes an owner rule file; a rule changes only through intake or retire with the owner's words
- Under store authority, offer Lervo's own layout moves, instruction bootstraps, and bridge updates as document proposals that land when applied.
- Work sent to another conversation is never refused for a limit and never lost: it is held, kept until the provider has it, and delivered with a note of how long it waited.
