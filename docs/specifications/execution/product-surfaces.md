# Product surfaces

Status: `active`
As of: 2026-11-29

The Lervo ADE is Lervo's reference product surface ([ADR-0673](../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md)). It and the terminal entrypoints compose the same headless core and preserve local repository authority.

## Contract topics

- [Architecture and ownership](product-surfaces/architecture-and-ownership.md): layers, dependency direction, state ownership, extension ports, and module-split requirements.
- [ADE acceptance](product-surfaces/ade-acceptance.md): the completion rule on the reference surface, its projections, acceptance evidence, and installed readiness.
- [Deliberation integration](product-surfaces/deliberation.md): formal decision-workflow scope, origin and participant binding, budgets, search, canonicalization, and evolution.
- [Search, knowledge, and compatibility](product-surfaces/search-knowledge-and-compatibility.md): Lexical v2, multi-corpus search, canonicalization, version evolution, migration, and rollback.
- [Surface observability](product-surfaces/observability.md): existing document coverage and evidence, resource, token, cache, stage, result, completeness, and comparison meanings across hosts.
- [Lervo ADE session-host protocol](product-surfaces/ade-session-host-protocol.md): proposed frames, handshake, sequencing, messages, and limits between the ADE interface and its session host.
- [Lervo ADE core link](product-surfaces/ade-core-link.md): proposed requests, decoded events, concurrency, and failure meaning between the session host and the resident Lervo process.
- [Lervo ADE agents](product-surfaces/ade-agents.md): proposed S2c agents: the selected project's agents in the sidebar, hiring by role, participants, and sessions that carry their agent.
- [Lervo ADE coordination](product-surfaces/ade-coordination.md): proposed S2h coordination: leases that grow as a conversation first writes each path, conflicts at claim time, sealing, and integration into one pull request.
- [Lervo ADE design system](product-surfaces/ade-design-system.md): active design language, token tiers, and the usage of each foundation, the entry to the visual language and the motion principles.
- [Lervo ADE visual language](product-surfaces/ade-visual-language.md): active glass, color, contrast, terminal, type, motion, and logo tokens for the first-party desktop surface of ADR-0613.
- [Lervo ADE motion](product-surfaces/ade-motion.md): active motion principles, tokens, and pattern catalog of the ADE.
- [Lervo ADE craft rules](product-surfaces/ade-craft.md): active rules for glass, controls, placement, motion, and verification that every ADE surface meets.
- [Lervo ADE screen review](product-surfaces/ade-screen-review.md): active checklist that a pull request changing what the ADE shows passes before it merges, with its real-window captures.
- [Context quality](context-quality.md): shared policy, retrieval, section preparation and outcome contracts for terminals and the ADE. Source implementation retains capability limits; real-provider quality, resource qualification and installed parity remain open.

## Product boundary

A product surface may render, cache bounded presentation state, collect user intent, and invoke authorized application commands. It cannot become the authority for repositories, work, conversations, knowledge, approvals, verification, or completion.

The ADE is the installed acceptance surface. A later surface may present the same state differently but must use the same durable identities, work, context, evidence, and source coordinates through the same core commands.

## References

- [ADR-0673](../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md)
- [ADR-0417](../../decisions/execution/applications/0417-own-discord-visible-reference-product.md) (superseded)
- [ADR-0418](../../decisions/execution/applications/0418-retain-deliberation-as-bounded-decision-workflow.md)
- [Product outcome convergence](../../roadmap/product-outcome-convergence.md)
