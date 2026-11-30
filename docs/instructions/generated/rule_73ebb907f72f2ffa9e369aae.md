---
lervo:
  durableInstruction:
    schemaVersion: 1
    ruleId: rule_73ebb907f72f2ffa9e369aae
    authority: explicit_user
    operation: add
    risk: low
---

# The Lervo knowledge store lives under the Lervo home as a per-project host store, not inside the checkout

The versioned Lervo knowledge store of ADR-0687 is located under the Lervo home directory as one host store per project ID, not under the evidence root inside a checkout. A store inside the repository directory would diverge for a second clone on the same host, disappear on a fresh clone, and be deleted together with the checkout, whereas one project on one host must read exactly one version. The existing event store and content-addressed storage code are reused with only the root changed, the digest fields stay as they are, and linked worktrees keep reading a single store that is now keyed by project. The four conditions recorded with the accepted ADR remain unchanged.
