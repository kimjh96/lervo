<!-- lervo-release package="@lervo/cli" version="0.97.2" schema="1" -->

## What's changed

- A fresh context server reads the work history page by page at a tool call, stops at the 500 ms budget, and goes on at the next call, so a busy host no longer kills it at the run limit; its exit line names recent event-loop stalls.
- Document freshness asks and reviews a finding whose pages cost more than a day budget over several days, keeping answered and agreed pages.
- The denial effect audit reads a Codex agent turn from its rollout file, so a review or comment a Codex agent posted despite a denial is recorded as a miss instead of the turn staying unaudited.
