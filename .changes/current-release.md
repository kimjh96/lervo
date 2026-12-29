<!-- lervo-release package="@lervo/cli" version="0.111.0" schema="1" -->

## What's changed

- A compaction of an agent's session is asked for the state of the work and a bounded index of names, so its summary is shorter and facts the work left behind do not pile up.
- Check each new lesson against the owner rules at a fraction of the cost, and leave a lesson that no session start gives out until one does.
- Lervo reviews the owner rules in force: it ends a request once the project shows it is done, settles two rules that disagree, and tells the owner how to take either back
- What an agent says before it uses a tool, such as its answer to a message sent while it worked, shows in the conversation
