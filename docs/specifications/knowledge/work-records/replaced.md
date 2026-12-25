# What work records replaced

Status: `planned`
As of: 2026-12-02

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). The seven items below are what that design removed and what took the place of each; each is a plan item under `pli_cedc79fa6469eb5a69692e0f`.

| #   | Removed                                                                                                    | In its place                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | Counting messages and stops, held exchanges, the typed resume line, the hourly send limit and "3 in a row" | Nothing                                                                                                               |
| 2   | The AI guess of promises, its check, and waking the holder                                                 | Nothing                                                                                                               |
| 3   | Refusing the end of a turn                                                                                 | Rule 2                                                                                                                |
| 4   | Waking by name, owed answers, progress turns                                                               | The table of calls                                                                                                    |
| 5   | Everything in "GitHub" of [work records](../work-records.md#github)                                        | Nothing                                                                                                               |
| 6   | Pull request state, quiet times, the hourly sweep                                                          | An agent's conversation can go when its records have closed and Git holds its work here; the owner's when they say so |
| 7   | The count of open items, and six unrelated ones, in every turn                                             | The records whose move is that agent's. None: no line                                                                 |
