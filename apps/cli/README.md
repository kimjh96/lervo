# @lervo/cli

Lervo manages AI agent execution, evidence, and repository knowledge in local repositories. Initialization and help work locally.

## Prerequisites

Node.js 22.13 or later is required. A workflow that runs an agent needs Claude Code or Codex, signed in.

## First run

Initialize a repository and inspect available commands:

```sh
lervo init --name my-project
lervo --help
```

Preview initialization without writing files:

```sh
lervo init --dry-run --name my-project
```
