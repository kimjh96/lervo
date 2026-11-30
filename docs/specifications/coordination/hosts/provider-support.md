# Provider support for session shims

Status: `proposed`
As of: 2026-11-30

This page belongs to [session processes](session-processes.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). It separates what was run from what is inferred.

| Provider and mode                                      | Keeps running when the client goes away                                                           | Resumes by ID after the process ended                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code, `--print` with `stream-json` in and out   | Confirmed on 2026-11-30 with Claude Code 2.1.330, under a minimal holder                          | Confirmed: `--resume <session-id>` kept the context and the session ID                                                                                             |
| Claude Code, CLI (terminal)                            | Inferred: the shim holds the terminal master, as `tmux` and `dtach` do                            | Inferred from `claude --resume <session-id>` in the CLI's help; not run                                                                                            |
| Codex, `codex exec --json`                             | Not run under a holder; inferred, because it reads and writes only its pipes                      | Confirmed on 2026-11-30 with codex-cli 0.172.0 and `-m gpt-6-luna`: `thread.started` names the thread ID, and `codex exec resume <id>` kept the context and the ID |
| Codex, CLI (terminal), which hosted sessions use today | Inferred, as for the Claude Code CLI                                                              | Inferred from `codex resume [SESSION_ID]` in the CLI's help. The ID comes from the rollout file name; the adapter declares `resume: false` until it records the ID |
| Codex, `app-server`                                    | Not run; a possible alternative, through `codex app-server daemon` and `proxy`, both experimental | Not run                                                                                                                                                            |

The Codex check needed `-m gpt-6-luna`, because the login refused the configured default model, `gpt-6.1-sol`. The `provider_model` readiness requirement covers that gap.

The Claude Code check ran outside any repository with a minimal holder. The holder owned the process's pipes and replayed numbered lines from a Unix socket. Client A sent "Reply with exactly one word: ALPHA" and died before the answer. Client B attached from frame 0 and received the whole turn, ending in `ALPHA`. When the holder was killed, the process ended at the end of its stdin. `claude -p --resume <id>` then answered the question about the earlier word with `ALPHA`, under the same session ID. The holder served one connection at a time and missed a client that closed while the process was quiet, which the shim must not do.

This confirms only that a holder can replay from frame 0. Reattaching a real session host, and rebuilding a gap from the session record, are checked in H12.
