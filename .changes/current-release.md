<!-- lervo-release package="@lervo/cli" version="0.105.20" schema="1" -->

## What's changed

- Check agent memory against owner rules with calls of its own, up to eight a cycle, and ask first about the entries whose text reaches agents.
- Read the owner's earlier messages before writing or checking an owner rule, so a registered rule keeps the subject the owner was talking about.
