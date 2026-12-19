# ADR-0841: Move the rule set's position past versions that left the rules unchanged

Status: `proposed`
Decision date: 2026-12-19
Amends: [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (freshness of the built set)
Related: [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), `pli_22a1946f`, owner rule `rule_e340d7b83554658ffcdc362f`

## Context

Every hook checks the built set of every-action owner rules against the store events after the position the set records (ADR-0719). The position was the store's newest event when the set was built, and only a rebuild moved it. A rebuild follows only a version that changed an owner rule or a rule profile. Most versions change other knowledge, so every hook read more versions as the store grew.

On 2026-12-19 the owner's set for this project still recorded seq 73432, built on 2026-12-16. Its store had reached seq 89765. Each hook read 381 versions and migrations, and none of them touched a rule. In a profile of 160 real tool calls replayed on main (host load about 26), this check was the largest cost a hook itself controls.

On a copy of that store (host load about 15), reading the file and checking it took 7.37 ms at p50 (max 9.37 ms, 30 runs). Checking from the store's newest event took 0.08 ms. The first cost grows with every version until the next rule change.

## Decision

1. The freshness check returns either `stale`, or the newest change event it read (`checkedThrough`). The set matches the store through that event. When it reads no change event, `checkedThrough` is the set's own position.
2. When a hook finds the set current and `checkedThrough` is past the set's position, it writes the file again with the same rules at `checkedThrough`. Only a set kept beside the store (`authority: store`) is moved. The write is the same private atomic replace a build uses.
3. The position never passes what was read. A set built meanwhile from a rule change may be replaced by the older rules. Their position is then earlier than that change, so the next check finds the set stale and builds it again.
4. A failed write keeps the old position. The delivered set is still current, and the next hook reads the same versions again and tries the write again. The failure is not a miss: the set was checked and delivered whole.

## Rejected alternatives

- **Rebuild the set after every version.** Building reads every rule from the store, which costs more than one file write, and the writer would build on versions that cannot change the set.
- **Keep the checked position only in the context server's memory.** One-shot hooks that the server declines, and every new server, would read all the versions again.
- **Record the position in a separate file.** A reader would need two files to agree, and the set's position would no longer say through when the set is known current.

## Consequences

- A hook reads only the versions written since the last hook that checked, so the check's cost follows what changed, not the store's history.
- A new version costs the first hook after it one more private file write. On the copy above that first hook took 62 ms. Each later hook took 0.14 ms at p50 (max 0.32 ms, 30 runs) to read the file, check, and find nothing to move.
- `builtAt` still says when the rules were read; `seq` now says through when they are known current.

## Verification

- `packages/repository-knowledge-runtime/test/repository-rule-set-file.test.ts`: a check reports the newest version it read across pages, and finds a rule change past the first page; a kept set moves past versions that left the rules unchanged; nothing is written for a position that would not move or for a set not kept beside the store; a rule change after the moved position is still found stale.
- `apps/cli/test/terminal-rule-part-hook.test.ts` and `apps/cli/test/session-prompt-hooks.test.ts`: the hook paths that load the set still deliver it whole.
