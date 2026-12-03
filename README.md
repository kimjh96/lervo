# Lervo

Lervo lets you work on a repository with a team of AI agents. You hire agents by role and talk with them in conversations. They give each other work through work records. Lervo keeps your rules and each agent's memory in its knowledge store, so a new session starts from what earlier ones learned.

Lervo runs on your own Mac. It has no hosted service. Agents run in Claude Code or Codex under your own sign-in.

## What you work with

- **The Lervo app.** A macOS app: your projects, their agents, and their conversations in one window. Each agent works in a session that runs your installed Claude Code or Codex CLI ([sessions](docs/specifications/execution/product-surfaces/ade-sessions.md)).
- **An agent team.** Each project hires agents by role, such as a product owner, an engineer, a reviewer, or a designer. Each agent has a name, a mark, a model, and its own context. `lervo role list` shows the roles a project can hire. A repository can add its own in `.lervo/roles/` ([agents](docs/specifications/execution/product-surfaces/ade-agents.md)).
- **Conversations.** You start a conversation with the agents you choose, and you can add more later. Each agent works in its own worktree and branch. It reads the other agents' work and writes only its own. Claims keep their changes apart ([conversations](docs/specifications/execution/product-surfaces/ade-rooms.md), [coordination](docs/specifications/execution/product-surfaces/ade-coordination.md)).
- **Work records.** An agent gives work to another with `lervo work assign`. The other agent closes it with `lervo work done`, or asks a question with `lervo work ask`. A change to a work record starts the agent it reaches. A name in a message alone calls no one ([work records](docs/specifications/knowledge/work-records.md), [commands](docs/specifications/knowledge/work-records/commands.md)).
- **The knowledge store.** Your rules, the skills Lervo learns, and each agent's memory live in Lervo's store on your Mac, one store per project. Lervo captures a rule from what you say and delivers it to each session before the reads and actions it covers. `lervo knowledge rules` lists the rules, and `lervo agent memory show` shows an agent's memory ([knowledge store](docs/specifications/knowledge/knowledge-store.md), [rules](docs/specifications/knowledge/knowledge-store/rule-lifecycle.md), [memory](docs/specifications/knowledge/knowledge-store/agent-memory-entries.md)).
- **Instructions for one agent.** You can give one agent instructions of its own: a persona (how it speaks and acts), a focus, or a habit. Lervo keeps your exact words. Until you give one, an agent follows defaults from its role and from `.lervo/agent-defaults.json` ([instructions](docs/specifications/execution/product-surfaces/ade-agents.md#the-owners-instructions-for-one-agent)).
- **Evidence.** Lervo records which context it selected, loaded, and delivered to a session, and what the session used. It marks work it could not observe as `unmanaged` ([execution](docs/specifications/execution.md)).

The repository keeps what you review: code, documents, skill definitions, verification, and execution events. The knowledge store keeps what Lervo learns. Search indexes and graphs can be rebuilt from both.

## Install

You need macOS, Node.js 22.13 or later, Git, the [GitHub CLI](https://cli.github.com), and Claude Code or Codex, signed in.

Install the CLI from the latest release:

```sh
gh release download --repo kimjh96/lervo --pattern 'lervo-cli-*.tgz'
npm install --global ./lervo-cli-*.tgz
lervo --version
```

Later, `lervo host upgrade --from-release <tag> --repository kimjh96/lervo` shows the plan for a newer release, and `--apply` installs it.

The app is built from source for now. Building needs [pnpm](https://pnpm.io) and [rustup](https://rustup.rs), which installs the Rust version the repository names:

```sh
git clone https://github.com/kimjh96/lervo.git
cd lervo
pnpm install
pnpm --filter @lervo/ade bundle --bundles app
cp -R apps/ade/target/release/bundle/macos/Lervo.app /Applications/
```

## First use

1. Open Lervo. The first screen offers Open Folder, Clone Repository, and New Project. Lervo sets the folder up as a Lervo project when it is not one yet.
2. Hire agents from the Agents section in the sidebar. Start with a product owner.
3. Start a conversation with the agents you need, and say what you want done.

Without the app, run `lervo init` in a repository, and `lervo agent hire --role <role> --write` to hire. In a repository that already uses Lervo, `lervo upgrade` brings it to the installed release ([upgrade](docs/roadmap/onboarding/repository-upgrade.md)). The [CLI guide](apps/cli/README.md) covers the commands.

## Contributing

Agents follow [AGENTS.md](AGENTS.md). The [system architecture](docs/architecture/system.md) shows how the parts fit. Commit messages follow the [commit convention](docs/foundation/commit-convention.md), and source changes follow the [code convention](docs/foundation/code-convention.md).

## License

Lervo is licensed under the [Apache License 2.0](LICENSE).
