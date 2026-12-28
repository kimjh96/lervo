# Inspection

`lervo knowledge convergence status [--json]` and `inspect [--json]` share a read-only storage inspection path. Other trailing arguments are rejected. Both emit JSON; `--json` enables indentation. After storage opens, a finally block attempts to close it.

A failed inspection, owner command, continuity doctor, or provider probe prints its code and then one fixed sentence that says what Lervo could not do. The failure's own message stays out, because it may name a private path or hold a provider's words. The code is the failure's own only when it matches `^[A-Za-z][A-Za-z0-9_]{0,127}$`; otherwise it is the command's, here `knowledge_inspection_failed`. With `--json` the same code and sentence are one JSON envelope on standard output. A wrong command line prints `command_arguments_invalid`, what is wrong, and the usage ([ADR-1032](../../../../decisions/operations/diagnostics/1032-print-a-failures-code-first-and-the-usage-only-for-a-wrong-command-line.md)).

The status object's `owner` is the latest [cross-host ownership](../ownership-and-activation/cross-host-ownership.md) verdict from the private fence, or `null` if this host never observed ownership.

## Owner commands

`lervo knowledge convergence owner status [--json]` prints this host's hash, label, mode, and verdict without contacting the Hub or printing Hub coordinates.

`lervo knowledge convergence owner release [--json]` releases a held Hub lease and makes this host yield for one lease lifetime.

A failed owner command without a code that may be shown reports `convergence_owner_command_failed`. `publish` was removed with knowledge publication ([ADR-0708](../../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md)).

`lervo knowledge convergence owner acknowledge [--json]` ends the notice of the last move that rewrote the base branch (ADR-0704) and prints the move it acknowledged.

## Continuity doctor

`lervo knowledge convergence doctor [--json]` inspects every repository in the host registry and Node fleet registry, plus the current one. It reports delegation, policy, owner-host, lease, publication, resident, hook-runtime, replica, and peer facts with one remediation per finding. It changes no file, reads peers live from the Hub in Hub mode, and exits 1 when any finding needs attention or is Lervo debt. Under [ADR-0561](../../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) its status is `healthy`, `attention`, or `lervo_debt`, and `summary.lervoDebt` replaces `ownerDecisions`. See [fleet continuity](../ownership-and-activation/continuity.md#findings).
