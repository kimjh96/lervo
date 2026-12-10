# Complete interfaces

Outcome: Paperclip-like and Buzz-like complete interfaces are built into Lervo.

State: `delivery required`.

Lervo retains a headless kernel and owns the Lervo ADE as the reference product surface over it ([ADR-0673](../../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md)). No surface creates another task, chat, workflow, memory, or truth database.

Completion: a real installed ADE journey shows each interface on the owner's Mac and in the ADE jobs of Code quality on Linux CI, under the increment rules of the [ADE delivery roadmap](../../../ade.md).

Separately installed products would need a new versioned host boundary; [ADR-0560](../../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed the first one. They may never become repository authority.
