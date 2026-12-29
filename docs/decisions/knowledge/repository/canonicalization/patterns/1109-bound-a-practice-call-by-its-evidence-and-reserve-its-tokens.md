# ADR-1109: Bound a practice call by its evidence and reserve its tokens

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0543](0543-learn-portable-skills-from-practice-in-the-knowledge-resident.md) (what the 32 KiB bound counts, and the unit of the daily budget), [ADR-0756](../../../documents/freshness/0756-estimate-a-freshness-review-call-by-its-measured-cost.md) (practice calls use the same estimate)
Related: [ADR-1068](../../../documents/capture/1068-review-the-rules-in-force-and-end-what-is-over.md)

## Context

A draft or review of a learned skill compares the evidence with every installed skill and every owner rule in force. The provider call refused any data over 32 KiB, as `source_incomplete`. That bound belongs to the evidence of one candidate. The catalog beside it has its own: 32 KiB of skills, and 256 KiB of rule texts, which ADR-1068 raised so that no rule is cut.

Measured on 2026-12-29 with the code of this repository on eight registered repositories, the catalog alone was over 32 KiB in five:

| Repository        | Rules | Catalog bytes |
| ----------------- | ----- | ------------- |
| shiflo            | 66    | 137,853       |
| plen              | 91    | 127,806       |
| flemo             | 71    | 118,448       |
| axli              | 69    | 98,403        |
| lervo             | 72    | 79,125        |
| argo              | 6     | 6,242         |
| digimon           | 1     | 352           |
| kimjh96.github.io | 0     | 24            |

In those five, no draft and no review could have been sent. The daily budget was a second stop. It allows 120,000 tokens, and it reserved one token for each request byte, so the catalog of shiflo or plen alone was over a whole day.

No candidate has met either stop yet. The kept daily counts of the registered repositories hold 45,801 observed turns and no candidate: every turn ended before assessment, because none was read as verified. That is a separate defect with its own work record. This decision removes the stops behind it.

## Decision

1. **The 32 KiB bound counts the evidence.** What the evidence is compared with, the catalog and the draft under review, goes beside it. Each keeps the bound of the module that made it. No rule text is cut or left out.
2. **Everything sent is checked for private text**, the compared parts too, before preparation and again at the call.
3. **The budget reserves tokens.** A practice call reserves the estimate of ADR-0756: 7,500 tokens and 0.375 per request byte, plus its output. Work added to a capture call reserves only the part per byte, since that call is made anyway. The daily bound stays at 120,000 tokens.

`provider-call-tokens.ts` holds the estimate for both users.

## Consequences

- The largest measured catalog with full evidence and a full draft is 178,813 bytes. It reserves 78,651 tokens, so one such call fits a day on which less than 41,349 were spent. Settling replaces the reservation with the reported usage.
- A catalog near its own 256 KiB bound would reserve more than a day allows and wait as `practice_budget_exhausted` every day. The largest today is about half of that. When a repository passes 200 KB, the daily bound needs a new decision.
- The estimate rests on 44 Claude calls of another task. No practice draft has been sent, so its own cost is unknown.

## Verification

`practice-provider.test.ts` sends 66 rules of 128 KB whole, refuses evidence over 32 KiB, and refuses private text in a compared part. `practice-budget.test.ts` admits the review of the largest measured catalog on an unspent day. An installed draft remains unobserved.
