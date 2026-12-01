---
lervo:
  durableInstruction:
    schemaVersion: 1
    ruleId: rule_b55c6d922f40eccc7a60f1c2
    authority: explicit_user
    operation: replace
    risk: high
    classification:
      - consolidates-duplicate-rule
      - explicit-user-directive
      - infrastructure-retirement-impact
      - repository-scope
      - supersedes-host-rules
---

# Lervo runs on one local Mac host; the Hub, Worker, and WSL host are retired

Lervo runs on one local Mac host until the owner rebuilds the Hub, and the Hub, the Worker, and the WSL host are retired. Background knowledge maintenance, including for new projects, runs automatically on the Mac in standalone mode without a Hub lease or WSL failover, and still publishes its knowledge commits as pull requests. Do not design new work around cross-host exchange until the owner rebuilds the Hub. The owner rules rule_48c0b1aa56ba082da5c96794, rule_f5f3724fc3ec2813038a99e4, and rule_304aa2496fe08f7935fb1c8c assumed the Hub and the WSL host and no longer apply.
