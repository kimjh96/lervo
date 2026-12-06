# ADR-0723: Leave effort to the provider unless the owner chose one

Status: `accepted`
Decision date: 2026-12-05
Amends: [ADR-0647](../../orchestration/0647-choose-each-agents-model-and-effort-by-its-role.md) (a role no longer chooses an agent's effort), [ADR-0612](0612-choose-models-by-role-from-one-selection.md) (a role no longer has a default effort or an effort floor)

## Context

Lervo chose reasoning effort in three places that the owner never set:

- ADR-0647 gave each new agent an effort by its role: `high` for the product owner, `xhigh` for a developer, `medium` for a writer.
- ADR-0612 gave each model-selection role a default effort when its route named none (`DEFAULT_ROLE_REASONING_EFFORT`: `low` for background, `high` for reasoning and review).
- ADR-0612 also refused a reasoning or review route below `high`, and raised a named provider the role does not list to `high`.

On 2026-12-05 the owner asked for an `auto` effort, with Claude choosing (pli_608d5968). Claude Code 2.1.330 documents `auto` as "use the default effort level for your model" for `/effort` and the `effortLevel` setting, but its `--effort` option takes only `low`, `medium`, `high`, `xhigh`, and `max`. The owner then asked that new agents start at `auto` and that the code where Lervo picks an effort itself be removed, while an effort the owner chose is kept (pli_f695dbdc).

## Decision

- **An agent's effort is `auto` unless the owner chose one.** `auto` joins the agent efforts. A new hire runs on its role's tier at `auto`, with `source: role`. A model recorded with `source: role` reads as the role's model now: the current role's tier at `auto`, also after a role change, so the launch, `agents.list`, and `agent.model` name the same tier. A model recorded with `source: owner` stands.
- **`auto` is stored so that an older Lervo still reads it.** Before this decision, a reader accepted only the five named efforts, and one invalid agent made `agent-registry.ts` refuse the whole registry as `workforce_state_invalid`. That would break every agent and work command of a core that had not restarted after an upgrade, or of a host that rolled back. So this release reads a stored `auto` but never writes one:
  - A new hire stores no `model`. Every reader accepts that, and this release derives the role's tier at `auto`.
  - The owner's `auto` at the role's tier removes the stored `model`, with the same result.
  - The owner's `auto` at another tier is refused (`agent_invalid`), naming the role's tier.
  - A later release stores `effort: "auto"` with any tier, once every reader in use accepts it.
- **`auto` names no effort.** A hosted session for an agent at `auto` launches without `--effort`, so Claude Code runs at its model's default. A Codex hosted session takes no effort today, so `auto` changes nothing there. `auto` never reaches an adapter: the adapters' effort types stay the five named values.
- **The model selection has no role defaults and no floor.** A route's effort is the owner's. A route without one, an unset role, and a named provider the role does not list all leave the effort to the provider. `lervo model set review claude@low` is accepted. `lervo model show` prints `provider defaults` for an unset role.
- **The no-capability JSON runner names an effort only when its caller does.** Its fixed `low` filled in for every call without one, so removing the role defaults would have run review cross-checks at `low`. The invocation contract's effort becomes optional; without one, Claude Code runs without `--effort` and Codex without `model_reasoning_effort`. Provider admission never passed an effort, so admission is unchanged.

## What stays

The knowledge query runner keeps its fixed `low`. The product default search plan is qualified for that projector at `low` (ADR-0353), so a change needs requalification first.

## Consequences

- An agent runs at the provider's default effort until the owner sets one. For Claude Code that is its model's default, which may differ from the role efforts used before.
- Review and reasoning calls in Lervo's own work run at the provider default unless a route names an effort. Their former `high` floor no longer applies.
- Background knowledge calls run at the provider default unless the `background` role names an effort. A host that wants them cheap sets one, such as `lervo model set background claude@low`; the owner's Mac has that route today.
- Rollback: revert the change. Agent records hold `auto` only where the owner or a new hire set it; an earlier CLI rejects such a record as `agent_invalid`.
