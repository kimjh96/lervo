# Adapter execution and authorization

Built-in adapters may remain in process. External engines belong in adapter packages; core search, context, and provider orchestration must not import vendor SDKs. Third-party adapters would require a future versioned out-of-process protocol and exact installation lock; no such protocol exists today. Search must never dynamically resolve arbitrary modules, paths, packages, or URLs.

External data export, environment targets, network, credentials, retention, and cost require separate authorization. Secret bytes remain runtime-only.

Registering an adapter has no runtime effect. [ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed engine activation and rollout tooling, so making another engine operational requires a new decision tied to an observed need. Selected-adapter failure is fail-closed; runtime must not silently mix engines or fall back.
