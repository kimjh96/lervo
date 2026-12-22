#!/bin/sh
# Runs rustc as given. Its path tells the worktrees apart (`.cargo/config.toml`).
exec "$@"
