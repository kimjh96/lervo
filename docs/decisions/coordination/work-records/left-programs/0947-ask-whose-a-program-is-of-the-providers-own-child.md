# ADR-0947: Ask whose a program is of the provider's own child, and name what ended

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0911](0911-end-what-a-command-leaves-when-it-ends.md) (decision 3, and what its log may say)
Related: [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md)

## Context

In its first two hours in the installed ADE 0.27.21, the cleanup of ADR-0911 ended 42 programs. The diagnostics log gave their count only. Nobody could say whether one of them had to go on.

One kind did have to. A tool server, such as an MCP server, may start a helper through a launcher that leads a kernel session of its own and ends. A look noted the launcher as the command the helper came from, because of the line of parents it took the program nearest to the provider that leads a kernel session, and a tool server leads none. Once the launcher ended, the helper counted as left and was told, while its server ran. With real Claude Code 2.1.354 and a tool server that starts two such helpers, both ended in each of two runs.

## Decision

1. **A kernel session belongs to the provider's own child.** Of the line of parents, a look notes the process the provider itself started: a command's shell, or a tool server. What it started is told only once that child ended.
2. **Unknown while any child runs.** When no look saw where a kernel session came from, nothing in it is told while any child of the provider runs, a tool server included. Before, only a child that led a kernel session counted.
3. **The log names what ended and why.** For each program that ended after it was told, the diagnostics log says its number, the file name the system keeps of it, why it counted as left, and the number of the child it came from. A program that stays is named too. The name is never part of a decision.

## Alternatives rejected

- **A variable the provider sets only for commands.** Claude Code sets one, so a provider adapter could declare its name. When the provider stops setting it, the cleanup ends nothing any more and says nothing. The process table needs no agreement with a provider.
- **A list of tool servers or helpers.** It misses the next one.
- **The command line or the title in the log.** Either can hold a path, a prompt, or a secret.

## Consequences

- While a provider keeps a tool server running, what a command left stays when the command was too short to be noted: one that ran for less than about half a second while the provider was quiet. The log says `command_unknown`, and the session's end ends it.
- A provider that starts through a wrapper that stays running has one child, the wrapper. Everything then came from a child that runs, so nothing is told before the session ends.
- For a script the file name is that of its interpreter, such as `node` or `Python`. Which script it was, the log does not say. The time and the child's number lead to the command in the conversation.
