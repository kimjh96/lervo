# Background reusable-practice learning

Status: `historical`
As of: 2026-12-30

Superseded by: [ADR-1144](../../decisions/knowledge/repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md). Lervo learns no skills from practice.

## What it was to do

Lervo was to turn a verified piece of work into a portable skill in the background, reviewed by an agent other than its author, without a declaration at the end of a turn. [ADR-0543](../../decisions/knowledge/repository/canonicalization/patterns/0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md) was the design, after [ADR-0533](../../decisions/knowledge/repository/canonicalization/patterns/0533-remove-the-development-pattern-pipeline.md) had removed the pipeline that waited for declarations.

## What came of it

The source was wired in the standalone resident. In the installed product it observed 45,801 turns and made no candidate and no skill. A trial by hand on 20 verified turns showed what a repaired pipeline would give, and ADR-1144 records it. The exchange with a Hub was never built.

## What stays

- Skills that people write, and the observation of their use ([ADR-0542](../../decisions/execution/grounding/0542-observe-native-skill-use-instead-of-repeating-skill-disclosure.md)).
- The lessons agents keep ([ADR-0726](../../decisions/knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md)).
- The [events an old store may hold](../../specifications/knowledge/practice-learning.md).

## When to open it again

ADR-1144 names the measurement that would.
