# ADR-0947: Ask whose a program is of the provider's own child, and name what ended

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0911](0911-end-what-a-command-leaves-when-it-ends.md) (decision 3, and what its log may say)
Related: [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md)

## Context

In its first two hours in the installed ADE 0.27.21, the cleanup of ADR-0911 ended 42 programs. The diagnostics log gave only their count, so nobody could say whether one of them had to go on.

One kind did have to. A tool server, such as an MCP server, may start a helper through a launcher that leads a kernel session of its own and ends. Of the line of parents, a look took the program nearest to the provider that leads a kernel session as the command the helper came from. A tool server leads none, so the look noted the launcher. Once the launcher ended, the helper counted as left and was told, while its server ran. With real Claude Code 2.1.354 and a tool server that starts two such helpers, both ended in each of two runs.

The provider's own child is not always the child of the process the session host started. A version manager may start the provider through a wrapper that stays until the provider ends. In the process table that wrapper and its provider look like a provider and its tool server: a process, and a child that runs as long as it does. Taking the first process for the provider then holds back everything the provider's commands leave, although ADR-0911 ended it.

## Decision

1. **A kernel session belongs to the provider's own child.** Of the line of parents, a look notes the process the provider itself started: a command's shell, or a tool server. What it started is told only once that child ended.
2. **The provider is every process that reads what the session host writes.** A wrapper hands its input on to the provider; a tool server or a command gets an input of its own. So the provider is the process the session host started, and each process that one of these started in the same kernel session and that reads the same input. No name and no provider setting counts. The system tells what a process reads: `lsof` on macOS, `/proc` on Linux. A child that reads something else is asked once.
3. **Unknown while any child runs.** When no look saw where a kernel session came from, nothing in it is told while any child of the provider runs, a tool server included. Before, only a child that led a kernel session counted.
4. **The log names what ended and why.** For each program that ended after it was told, the diagnostics log says its number, the file name the system keeps of it, why it counted as left, and the number of the child it came from. A program that stays is named too, with the child it waits for when a look saw that child (`starter_runs`). The name is never part of a decision.
5. **A look that cannot tell says so and loses nothing** (added 2026-12-25).
   - The system may not say what a child reads, as when `lsof` fails. The look then notes each kernel session both under that child and under what the child started, so a later look that can tell finds the note that holds.
   - What an earlier look found does not count: that look may have met a tool server while it still read the provider's input.
   - What would have been told if the child were the provider is held, and the log says `provider_unknown` instead of `starter_runs` or `command_unknown`.
   - Before, the log named the provider as a starter that runs, and a note made during such a look was lost for a program without the run's name.
6. **A look waits 4 seconds for the system, and the session's end goes before the next look** (added 2026-12-25).
   - All a look asks `lsof` together has one deadline (`LONGEST_ASKING`). What it was not told by then is unknown, as in decision 5; a part of an answer is dropped, since it may end inside a line (`apps/ade/session-stream/src/family/told.rs`).
   - The provider's end waits for the look under way and for no other.
   - Before, nothing ended a wait for `lsof`, and looks that were due could go before the end, so a session whose `lsof` hung was not ended within the 8 seconds a stop has.

## Alternatives rejected

- **A variable the provider sets only for commands.** Claude Code sets one, so a provider adapter could declare its name. When the provider stops setting it, the cleanup ends nothing any more and says nothing. The process table needs no agreement with a provider.
- **A list of tool servers or helpers.** It misses the next one.
- **The first process alone, or the last of a chain of only children, as the provider.** The first is wrong behind a wrapper. The second takes a provider with one tool server for a wrapper, and ends that server's helpers.
- **Keeping a child as the provider once a look found it to be.** It tells the leftovers of a wrapped provider although a later look is told nothing. But a tool server that a look met with the provider's input then counted as the provider for as long as nobody told, and three programs it had started ended while it ran, in each of three runs with real processes. Leaving a program running until a look can tell costs less than ending one that is in use.
- **The provider's own word on its process number.** Neither the core nor the session host gets one from every provider, and a wrapper is there before the provider says anything.
- **Reading the input through the system's own call on macOS.** It takes unsafe code, which the ADE workspace forbids. Asking `lsof` about four processes took 14 ms at the median of 20 runs on a Mac with 655 processes.
- **The command line or the title in the log.** Either can hold a path, a prompt, or a secret.

## Consequences

- **Short commands:** While a provider keeps a tool server running, what a command left stays when the command was too short to be noted: one that ran for less than about half a second while the provider was quiet. The log says `command_unknown`, and the session's end ends it.
- **Wrapper with another input:** A wrapper that stays and gives its provider another input, such as one that runs it in a terminal of its own, cannot be told from a provider with a tool server. What the commands leave then stays until the session ends. The log names each such program once with `starter_runs`, and gives the same child for all of them: the wrapped provider.
- **Unknown input:** While the system does not say what a wrapped provider reads, what its commands leave stays until a look can tell or the session ends. No look is made for that alone: when the cause lasts, as for a child that closed its input, looks would go on for as long as the session.
- **Unanswered `lsof`:** A session's end first waits for the look under way, up to 4 seconds, and then for the provider's own end.
  - With an `lsof` that hung, a stop took 2.9 to 3.7 seconds in 6 runs, and about 4.1 seconds in 4 runs when it came as the look began to ask.
  - From that moment a provider that needs 3 seconds to end took 7.1 to 7.2 seconds, and one that ignores the signal was killed at the 8 seconds a stop has and gone after 8.2 (4 runs each).
  - Behind a wrapper a look asks `lsof` three times, so an `lsof` that takes more than about 1.3 seconds each time leaves the provider unknown there.
  - On a Mac with a load of 25 to 33, the slowest of 318 answers took 0.83 seconds.
- **Missing names:** The look after a program ended writes its name to the log. A session that ends before that look leaves out the name; a slow `lsof` makes this more likely.
- **Nested wrappers:** When a wrapper runs the provider through another wrapper and nobody tells of either, only the outer one is noted both ways.
- **Helpers that read the provider's input:** A helper that the provider starts in its own kernel session, and lets read the provider's own input, is taken for a part of the provider. What such a helper starts through a launcher is told once the launcher ended.
  - The same holds for a tool server that gives up the provider's input only later, for a launcher that a look saw while the server still had it: the note names the launcher alone.
  - How often either happens is not measured. Of 15 children of 7 running Claude Code providers, none read its provider's input (2026-12-25).
- **Scripts:** For a script the file name is that of its interpreter, such as `node` or `Python`. Which script it was, the log does not say. The time and the child's number lead to the command in the conversation.
