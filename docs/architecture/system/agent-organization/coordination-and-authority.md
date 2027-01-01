# Coordination and authority

- Organization coordination uses the same authority paths for every agent: assignments and workstreams.
- Consequential effects are cross-checked, made reversible, and reported after the fact. Approvals stay as recorded evidence, not admission gates.
- [ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed the multi-team operating report and the executive policy evaluator.
- `ceo` is a built-in role template. An agent with this repository's `product-owner` role, which extends it, is the owner's operational proxy, not a second owner authority.
- Repository product-owner delegation is limited to one exact team.

## Details

- [Executive coordination and authority](coordination-and-authority/executive.md)
- [Product-owner delegation](coordination-and-authority/product-owner-delegation.md)
