# ADR-0870: Share Rust builds between worktrees, but not finished programs

Status: `accepted`
Decision date: 2026-12-22
Related: [ADR-0704](../services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), [ADE performance, "Build cache"](../../../foundation/ade-convention/performance.md)

## Context

Every worktree of a checkout was meant to build the ADE's Rust code into one directory, which package scripts named through `CARGO_TARGET_DIR`. Three things were wrong with it, seen on the owner's Mac on 2026-12-22:

- **Agents run Cargo directly.** In 7 days, 460 commands ran `cargo` without the script and 2 went through it. Each direct build made its own `apps/ade/target`; 9 worktrees held 59 GB.
- **The bound was almost never applied**, because only the script pruned the directory.
- **Two worktrees could take each other's code.** Cargo names a workspace crate's build after its path inside the workspace and judges it by file times. In a small reproduction, a test in the second worktree ran the first worktree's code and passed. The directory's lock did not prevent this, since it only kept two commands from running at once.

## Decision

1. **Cargo's own configuration shares the builds.** `.cargo/config.toml` at the repository root sets `build.build-dir` to `lervo-ade-build` in Cargo's home, so every command in every worktree uses it, whoever starts it.
2. **Finished programs stay in their worktree.** `apps/ade/target` holds only the programs, examples, and bundles its own source built. Nothing another worktree builds can replace a program that is being tested, measured, or installed.
3. **Workspace crates are built per worktree, dependencies once.** A `rustc-workspace-wrapper` that only starts the compiler has an absolute path in each worktree, and Cargo makes that path part of the name of a workspace crate's build. The wrapper runs in bash: dash, the `sh` of CI's Ubuntu, drops the variables in which Cargo names a program with a dash in its name to the integration tests. Clippy replaces the wrapper, so `CLIPPY_CONF_DIR`, which it records, does the same for its findings.
4. **The cache has one bound, 16 GB, checked at most once a day by a push.** The pre-push check runs the prune and never lets it decide the push. It drops what has gone unused; over the bound it drops incremental caches, then builds that a newer one followed a day later or more, and last everything.
5. **The prune holds Cargo's own locks**, of the debug and the release profile, also one the cache does not have yet: its first build waits for the prune. While a build runs it removes nothing, says so, and stays due.
6. **The wrapper script, the directory's lock, and the re-run under it are removed.** What they protected is no longer shared.

## Consequences

- A new worktree compiles only the workspace's crates. Measured once with `cargo test --workspace --no-run`, a second copy of the source compiled 9 crates, added 2.0 GB to a cache of 3.8 GB, and kept 182 MB of finished programs of its own. Those builds stay in the cache, and go once another worktree's are 14 days newer, or one day newer when the cache is over its bound.
- The cache can pass its bound between two prunes, and stays over it while nobody pushes.
- A worktree still holds its finished programs. They go with the worktree.
- A prune can remove a test program between its build and its run. The run then fails by name; it does not pass.
- Two installs at once no longer wait for each other. Each builds in its own clean worktree, and the swap into `/Applications` is still a rename that refuses when it cannot finish.
- Cargo 1.91 or newer is needed. An older one ignores the setting and builds everything in the worktree, as before.
- The prune knows how the pinned Cargo, 1.99.1, lays the cache out. Cargo 1.100.1 has no `deps` directory there, so raising the version in `rust-toolchain.toml` needs the prune changed with it; `build-cache-worktrees.test.ts` fails until then.
- The former directory, `lervo-cargo-target` in the checkout's shared Git directory, is not used any more and is removed by hand once no open branch predates this decision.
