#!/usr/bin/env bash
# Runs rustc as given. Its path tells the worktrees apart (`.cargo/config.toml`). It is bash since
# dash, the `sh` of Debian and Ubuntu, drops the environment variables whose names hold a dash, and
# Cargo names a program to its integration tests that way (`CARGO_BIN_EXE_lervo-session-host`).
exec "$@"
