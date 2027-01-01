# ADR-0823: Fill a denied call's answer with the rules it selects

Status: `accepted`
Decision date: 2026-12-17
Amends: [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (how many rules one denial carries), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#before-an-action)
Amended by: [ADR-1196](call-acts/1196-bring-the-owner-rules-a-read-had-no-room-for-with-the-next-answers.md) (a read's answer carries more)
Related: [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)

## Context

[ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) denies a write or an action while any `required` or `normal` rule it selects is undelivered. Each denial carries 1,500 characters of those rules, at least one whole rule, and the agent repeats the call for the rest.

The call does not run while it is denied, so splitting the rules across denials delivers the same text. It adds only retries, and each retry sends the call's whole input again. On 2026-12-17 a 6.5 KB `Write` was denied five times (pli_90a292d7).

The 1,500 characters are not a provider limit. A Claude answer holds 9,000 characters and a Codex answer 4,000. A denial already spends part of that room on the rules for every action ([ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)) and on the every-reply ending (ADR-0728, shortened by ADR-0822 in pull request #1729).

## Decision

### A denied write or action fills the answer

When a write or an action is denied for its rules, its narrowed rules fill what the provider's answer has left, not 1,500 characters. The room is the provider's answer limit, less the every-reply ending and its separator, less what earlier calls of the same answer took, less the rules for every action this answer carries. It is never smaller than 1,500 characters. Each rule still comes whole, the order is unchanged, and the "more owner rules this call selects come in full when you repeat it" line still counts what did not fit.

A read and a prompt keep 1,500 characters. Their rules ride as context on a call that runs, so a larger answer there would cost every read, not just a retry.

### Later calls of a denied answer wait for the repeat

One tool call can hold several calls, such as a shell command that writes a path and commits. Once one of them is denied with a filled answer, the hook selects nothing for the calls after it. The repeated call selects for them. Without this, a later call would add at least one whole rule past the room, and the provider would cut the answer at its limit after the rule was counted as delivered.

### Why a call can still be denied more than once

- **Rules larger than one answer.** When the rules a call selects, together with the rules for every action, exceed the room, the rest come with the repeat. In the replay below, 1,313 of the 6,853 denials left are a second or later denial of the same call.
- **Codex.** A Codex answer holds 4,000 characters, less than half of Claude's. The same replay with that room removes 20% of the denials, not 62%.
- **Several calls in one command.** A later call's rules come with the repeat, as above.

Every denial still carries at least one more whole rule, so the retries end.

## Evidence

Replayed from the nine largest Claude transcripts on 2026-12-17, 468,682 tool calls and 22,243 writes (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`). A chain is the denials of one call before it runs. "After" packs every rule block a chain carried, those for every action included, into the answer's room less the chain's ending and 300 characters for the version and count lines. Resent input is the serialized input of each denied call.

| Transcript | Tool calls | Writes | Denials        | Denials per 1,000 writes | Resent input per 1,000 writes (KB) | Longest chain |
| ---------- | ---------- | ------ | -------------- | ------------------------ | ---------------------------------- | ------------- |
| Kian       | 82,787     | 3,910  | 2,895 → 1,020  | 740 → 261                | 1,447 → 526                        | 13            |
| Iris       | 73,334     | 1,715  | 2,303 → 829    | 1,343 → 483              | 3,450 → 1,347                      | 14            |
| Noa        | 54,303     | 4,844  | 3,203 → 918    | 661 → 190                | 1,241 → 340                        | 21            |
| Eren       | 56,833     | 2,720  | 1,775 → 950    | 653 → 349                | 745 → 338                          | 26            |
| Haru       | 59,182     | 1,928  | 2,309 → 745    | 1,198 → 386              | 1,723 → 592                        | 18            |
| Lumi       | 36,163     | 1,168  | 2,239 → 625    | 1,917 → 535              | 2,790 → 775                        | 20            |
| Dain       | 42,320     | 1,355  | 2,348 → 835    | 1,733 → 616              | 3,048 → 1,143                      | 13            |
| Noel       | 37,727     | 3,592  | 640 → 564      | 178 → 157                | 196 → 179                          | 13            |
| Juno       | 26,033     | 1,011  | 414 → 367      | 409 → 363                | 387 → 342                          | 9             |
| All nine   | 468,682    | 22,243 | 18,126 → 6,853 | 815 → 308                | 1,412 → 518                        | 26            |

Denials count writes and actions, so the rate per 1,000 writes can exceed 1,000. Per 1,000 tool calls, denials go from 38.7 to 14.6 and resent input from 67,033 to 24,571 bytes. With Codex's room the nine give 17,721 → 14,185 denials.

### Limits

- This is a replay of stored transcripts, not a measurement of the installed product. The installed build is measured after release, under the same denominators.
- Seven transcripts are from axli agents, whose path rules are long; Juno and Noel hold few narrowed rules, so they gain about 11%.
- The replay packs the rules for every action and the narrowed rules together. The hook packs the first within ADR-0719's room and the second in what is left, so a chain near the limit can take one more denial than the replay shows.

### Installed measurement

CLI 0.102.0 (tag `v0.102.0`, 6e9222009) is the first release with this decision. It was installed on the owner's Mac at 04:33Z on 2026-12-18. The measurement reads every Claude transcript on that Mac. "Before" is 2026-12-17 11:00Z to 2026-12-18 04:33Z, and "after" is 04:34Z to about 10:55Z. A denial is a tool result that starts with Lervo's `PreToolUse` hook error. Resent input is the serialized input of the denied call, as in the replay.

| Window | Transcripts | Tool calls | Writes | Denials | Denials per 1,000 tool calls | Resent input per 1,000 tool calls | Denials per 1,000 writes | Resent input per 1,000 writes (KB) |
| ------ | ----------- | ---------- | ------ | ------- | ---------------------------- | --------------------------------- | ------------------------ | ---------------------------------- |
| Before | 26          | 17,980     | 484    | 760     | 42.3                         | 93,354 bytes                      | 1,570                    | 3,468                              |
| After  | 38          | 10,711     | 173    | 148     | 13.8                         | 24,526 bytes                      | 856                      | 1,519                              |

Per 1,000 tool calls, the installed build has 67% fewer denials. The replay predicted 62% fewer (38.7 → 14.6). Resent input per 1,000 tool calls fell by 74%. Denied writes went from 183 to 18, or from 378 to 104 per 1,000 writes.

The rates per 1,000 writes differ from the replay's 815 → 308 for three reasons:

- **Few writes after the install.** The after window holds 173 writes. Denials also count actions, and writes made up 2.7% of tool calls before and 1.6% after. A rate per 1,000 writes therefore moves with that mix. The rate per 1,000 tool calls is the comparable one.
- **The before window lost transcripts.** ADR-0821 removed eight old transcripts at their agents' next session change on 2026-12-18, Eren's and Noel's among them. Those transcripts held part of the before window. The before window counts only the 26 transcripts that were still present.
- **The replay chose the nine largest transcripts.** Seven of them belong to axli agents, whose path rules are long. The installed measurement counts every agent.

The same transcripts show how often a write's rules took more than one denial. Here a chain is the denials of a write to one file in a row, until a write to that file runs.

| Window | Chains | One denial | Two or more | Longest |
| ------ | ------ | ---------- | ----------- | ------- |
| Before | 56     | 14         | 42          | 10      |
| After  | 16     | 14         | 2           | 2       |

Each window also holds one chain whose write never ran. Both two-denial chains after the install belong to axli agents. Their first denial carried four rules in 7,678 characters and said more rules would come with the repeat. Their second carried one rule. This is the "rules larger than one answer" case above.

Not measured: terminal and ADE sessions separately, and Codex sessions. Each is unknown.

## Rejected alternatives

- **Raise the 1,500 characters for every delivery.** Reads and prompts would carry larger context on calls that run, which costs every session, not only retries.
- **Deliver narrowed rules at session start.** ADR-0729 moved them to their actions so that sessions do not carry rules they never use.

## Consequences

- A denial is larger, up to the provider's answer, and there are fewer of them. The rule text an agent receives is the same.
- Codex sessions keep most of their retries until a Codex answer holds more.

## Verification

- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: five ADE rules of about 720 characters each arrive in one denial within 8,600 characters, and the next call runs. With the rules for every action in a 5,000-character room, the denial carries them all and names the rest. A room under 1,500 characters and a read with a large room both match the 1,500-character selection.
- `apps/cli/test/terminal-knowledge-delivery.test.ts`: a Claude `Edit` selecting about 2,900 characters of path rules is denied once with all of them, and the repeated `Edit` runs. The test fails with the hook's room removed. A shell command that commits and writes is denied with the commit's rules only, then with the write's, then runs.
