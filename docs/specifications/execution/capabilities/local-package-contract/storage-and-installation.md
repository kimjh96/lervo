# Storage and installation

Project packages live lazily under `.lervo/capabilities/packages/`; user packages live under `~/.lervo/capabilities/packages/`. Local validation, installation, listing, and resolution work without a Hub.

Installation is plan-first; apply requires the current plan hash. Existing coordinates are idempotent for identical content and conflict for different content.

Project packages are host-local state ([ADR-0775](../../../../decisions/execution/orchestration/capability-packages/0775-keep-project-capability-packages-out-of-git.md)). Before Lervo writes a project package, it creates `.lervo/capabilities/.gitignore` containing `*` when that file is missing. The pattern covers the packages and the ignore file itself, so no install leaves untracked bytes. Lervo never rewrites an ignore file it finds there. When the folder exists without an ignore file, the capability migration plan reports `packageIgnore: "pending"` and is `ready`, so the next `lervo upgrade` marks a checkout that installed packages earlier even when no skill changed. A repository shares a skill through `.agents/skills/`, not through its installed package. Earlier versions of a generated package stay installed, because an agent may bind one.
