# ADR-1102: Load only the running command's code from a split runtime

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0087](../0087-single-bundle-cli-deployment-unit.md) (the shared runtime is many files, and a command loads its own)
Amends: [ADR-0844](../../execution/verification/0844-load-each-schema-validator-on-first-use.md) (the limit of 1,152 files is no longer 1,024 schemas plus 128 other members)
Amends: [ADR-0167](../0167-platform-bound-standalone-node-distribution.md) (private runtime code is in the split shared runtime too, not in `dist/bin.js` alone)
Amends: [ADR-0485](../../knowledge/semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (an installed runtime's digest covers `repository-runtime.json`, which names every part, not one file)
Related: [ADR-0665](../0665-keep-two-host-cli-installs-and-one-previous-node-runtime.md)

## Context

Every `lervo` command is a new process, and each one loaded the whole shared runtime, a 16.8 MB file that holds every command. Loading it took about 175 ms of CPU time. `lervo --version` used 232 ms in all, where an empty Node process used 29 ms.

Two things kept the code together. `main.ts` imported every command to build its table and the usage text. And a package's index re-exports all of the package, while esbuild puts in a file whatever its entry reaches. Splitting the build alone therefore left 5 MB in every command's start.

## Decision

1. **A command's code loads when the command runs.** `apps/cli/src/main.ts` imports only what every start needs. Each command and each default service loads its module on first use. `lervo knowledge`, `lervo agent memory`, and `lervo terminal` do the same for their subcommands. The whole usage text lives in `cli-usage.ts`, because naming every command's usage loads every command. The runtime build runs that module's sources and puts the finished text in its place, so showing it loads no command and never shows an older compiled text.
2. **The shared runtime is a split build.** Its entries are `repository-runtime.js`, the whole composition that the Node runtime and other consumers load, and `repository-runtime-cli.js`, which `dist/bin.js` loads. Shared code goes to members named `repository-runtime-<name>-<hash>.js`. The inventory already binds every member.
3. **A name is imported from the module that declares it.** `declaring-module-imports.mjs` rewrites each named import of a workspace package while the runtime is bundled. Source files keep importing from the package's index, so package boundaries do not change. An import the rewrite cannot follow stays as written and loads its package whole.
4. **The build bounds what a start loads.** `command-start-budget.mjs` names the bounds. The build fails when `main.ts`, the usage text, `lervo terminal`, or the agent memory reader loads more at once.
5. **A build is named by its inventory.** The stalled-stage evaluation contract (ADR-0485) and the upgrade plan's build hash read the file they ran from. That file is now one part of the runtime, so both read `repository-runtime.json`, which changes when any member does. A bundle without an inventory is still named by its own file.

### Alternatives not taken

- **Lazy imports in one file.** The code would run later, but V8 still reads the whole file: 129 ms of CPU to load it.
- **A separate bundle per command,** as the Git hooks' gate has. About 30 commands would each repeat the code they share.
- **`sideEffects: false` in each package.** esbuild still put the same modules in the start.

## Evidence

One Mac at a load average of 28 to 54, both builds from the same `main`, run in turns. Values are medians; the time is for the whole command.

| Command                    | Runs | Time before | Time after | CPU before | CPU after |
| -------------------------- | ---: | ----------: | ---------: | ---------: | --------: |
| `--version`                |   10 |      251 ms |      52 ms |     232 ms |     51 ms |
| `agent memory show`        |   10 |      528 ms |     409 ms |     543 ms |    437 ms |
| `agent memory recall`      |   10 |      629 ms |     487 ms |     578 ms |    487 ms |
| `work list`                |   10 |      536 ms |     400 ms |     452 ms |    352 ms |
| `knowledge rules show`     |   14 |      548 ms |     335 ms |     344 ms |    247 ms |
| `terminal`, unknown action |   14 |      362 ms |     356 ms |     234 ms |    265 ms |
| `--help`                   |   14 |      647 ms |     907 ms |     259 ms |    403 ms |

The last two rows were then fixed. The same Mac at a load average of 50 to 74, against the same earlier build, in turns:

| Command                    | Runs | Time before | Time after | CPU before | CPU after |
| -------------------------- | ---: | ----------: | ---------: | ---------: | --------: |
| `--help`                   |   20 |    1,230 ms |      59 ms |     253 ms |     54 ms |
| `terminal`, unknown action |   20 |      809 ms |      57 ms |     242 ms |     58 ms |
| `terminal coverage`        |    8 |    1,000 ms |     337 ms |     378 ms |    205 ms |
| `terminal hook-times`      |    6 |    1,141 ms |     282 ms |     309 ms |    117 ms |
| `terminal status`          |    6 |    3,327 ms |   3,132 ms |   1,004 ms |    962 ms |

`lervo terminal hook` stays slower than before the split. The reviewer measured its CPU time against the same earlier build, in turns: 490 to 517 ms for one `UserPromptSubmit` (15 runs) and 329 to 373 ms for a wrong argument (9 runs).

The first `terminal status` after a file changes is left out: it took 89 to 116 s on either build, because it inspected the repository again. [ADR-1107](../../knowledge/maintenance/preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) shortens it.

66 calls across every command gave the same output, error text, and exit code from both builds. Three of them print the time they ran, and differ only there.

These are builds in a checkout. The times of an installed release are unknown.

## Consequences

- **Two commands first got slower.** `--help` loaded every command from many files, and `lervo terminal` still loaded all its subcommands. Decision 1's last two sentences fixed both (`pli_d1040fedbcf9aab34d3d48ac`); the second table has the times.
- **`lervo terminal hook` stays slower, and that is accepted until the next count, by 2027-01-31.** It serves every hook event, so a wrong argument alone loads 381 files (10.1 MB). Hooks run this command only where Lervo has no launcher it trusts; elsewhere they run the terminal hook's own bundle. Two places can name it:
  - **A hosted launch's hooks.** Its launch record says which way they run (`via`). On 2026-12-30 the owner's Mac held 256 records: 78 say `launcher`, none says `cli`, and 178 do not say, so their way is unknown.
  - **The claim handler in a worktree's `.claude/settings.local.json`.** One written while the launcher was not trusted, as during an upgrade, keeps the command until a session there is continued, and runs it before each write. No launch record shows it. On the same day all 62 such handlers on that Mac ran the launcher. Earlier ones that were since replaced are unknown.

  No provider settings in the 483 checkouts counted there name the command either. Other hosts are unknown.

  A bundle of its own, as the Git hooks' gate has, would add about 3.5 MB to every install. Loading by event would hardly help a prompt, which alone reaches 12.6 MB of modules. Neither is built while the counts on this Mac find no use. The command stays, because a session without a trusted launcher would otherwise have no hooks.

  An interim count on 2026-12-30, within half an hour of the install of 0.111.5, found the same: no launch record says `cli` (78 `launcher`, 178 unknown), all 59 claim handlers run the launcher, and no provider settings in 512 checkouts name the command. So little use says nothing about that release, so this count does not move the date.

  Both places are counted again by 2027-01-31, after some days of use (`pli_60cf97b5a06a59835febec48`). Lervo keeps only the newest 256 launch records, which reached back about 25 days that day, so a count sees no launch before them. If either names the command, first find why the launcher was not trusted, then decide whether the command needs its own bundle. If neither does, the acceptance is renewed only by writing the date of the next count here, and only from a count after some days of use; without one it ends, and the command gets its own bundle.

- **More files.** At this decision the runtime has about 620 JavaScript members (18.3 MB) beside 233 validators (10.1 MB): about 850 files and 28.4 MB, within the limits of 1,152 files and 64 MiB. Each schema adds a validator and each lazy module adds members, and about 300 more files fit. The build fails when they do not.
- **A running process reads its install later.** A resident may load a member long after it started, as it already did with validators. ADR-0665 keeps every install a live process runs. Rebuilding a checkout's `dist` in place can remove a member that a process started from it still needs, and that process must be started again.
- **A new top-level import in `main.ts` costs every command.** The build refuses one that passes the bound. An import that stays below it still needs a reviewer's eye.
- **Rollback.** Reverting the change returns to one file. No stored state depends on the split. The evaluation contract changes once with each release either way.
