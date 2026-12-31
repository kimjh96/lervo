# Document ownership

Each document has exactly one write model:

- `user`: register and read bytes; never rewrite automatically.
- `managed_blocks`: replace only an exact marked block after content-bound approval.
- `lervo_generated`: refresh only when prior generation proves ownership.

## Repository entrypoints

- **README**: by default, a byte-preserved public entrypoint that does not depend on normalization. Freshness checks inventory its protected public coordinates. [ADR-0560](../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed the optional improvement proposal.
- **AGENTS**: the provider-neutral agent entrypoint, with a fixed-size managed bootstrap. Repository knowledge resolves canonical instruction and skill routing by task purpose and target paths, so adding a source does not edit AGENTS.
- **CLAUDE**: imports AGENTS through a managed bridge and keeps its user region. Provider settings stay provider-specific. Migration adds only approved Lervo hooks and preserves all other semantics.
