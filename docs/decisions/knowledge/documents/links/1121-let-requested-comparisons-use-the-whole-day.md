# ADR-1121: Let requested comparisons use the whole day

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1065](1065-compare-decision-records-beside-the-cycles.md) (point 6: the two lanes share the day's calls, and requests go first)
Related: [ADR-0930](0930-compare-each-new-decision-record-with-the-older-ones.md) (the comparison), [decision record comparison](../../../../specifications/knowledge/document-freshness/decision-comparison.md), `pli_49dd3e6ca09982140b644564`

## Context

ADR-1065 moved the comparison out of the full cycles, so that its answer comes before a decision merges. CLI 0.109.0 brought it to this Mac at about 2026-12-28T18:30Z. The 34 decisions that merged here from 18:40Z to about 19:20Z on the next day were counted by the method of ADR-0930:

- 9 of 34 differ from an older record without saying so (26%, 95% interval 15 to 43%), and 2 are unknown. The first count was 32 of 60 (53%, 41 to 65%).
- Only 3 of the 34 were fully compared before they merged. 23 were compared after it, and 8 not at all.

So the share fell, but the comparison came too late to be shown as its cause.

The host log and the private store say why it was late. Each lane had 240 calls a day. On 2026-12-29 the requests had spent theirs at 09:12:56Z. Until 12:33Z the backlog went on with its own 240, on merged records that nobody asked about, while 11 to 18 requested decisions waited. After that nothing ran until midnight. On 2026-12-28 from 18:30Z it was the same: 0 calls for requests and 229 for the backlog.

## Decision

A UTC day has 480 calls for both lanes together, as before. A requested decision may use all of them. Merged records nobody asked about may use at most 240, and only while no requested decision can be asked about.

## Consequences

- The most a day can spend stays the same.
- On a day with many requests the backlog moves less, or not at all. 856 merged records were not compared on 2026-12-29.
- Requests that come after the backlog has used its 240 still have 240 of the day, the same as before.
- Whether 480 calls are enough for a day's requests is not known. Each new text of a draft is asked about from the start: 1047 had 7 texts and 22 calls, and 1088 had 8 texts and 17 calls.

## Rejected

- **Raise the requests' own limit and keep the backlog's.** The day would spend more tokens, and the backlog would still run while requests wait.
- **Remove the limits.** A loop of commits could then spend calls without end.
- **Use the older records picked for an earlier text of the same draft.** It would save the most expensive question, about 40,000 tokens. But a changed decision can differ from other records, and how often it does is not measured.

## Verification

- `packages/repository-knowledge-runtime/test/decision-comparison-pass.test.ts`: requests get the calls that are left past half of the day, merged records get none of them meanwhile, and no lane gets a call past 480.
- Not observed: the installed build. One installed day has to show how many decisions were compared before they merged, beside 3 of 34, on `pli_32526453ed2e9a629199253e`.
