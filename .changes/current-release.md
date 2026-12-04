<!-- lervo-release package="@lervo/cli" version="0.85.0" schema="1" -->

## What's changed

- A turn end the work room could not save no longer keeps the agent's room session from new work, and a reviewer can give its verdict on its own review from any of its sessions.
- Accept an approval of a pull request head when the merge commit that landed it only added clean merges of the target branch, and name each merge that kept an approval from counting.
- An owner's instruction for one agent is quoted without only the team agents' `@names` a message starts with; any other `@word` stays part of the sentence.
- Apply a lifecycle effect in the knowledge store view without the base-branch rule, so background knowledge refresh under store authority no longer stays blocked as not_on_base
- Every session now receives every owner rule that applies to every action in full, from a set built once per rule set, even when the context server is slow or down.
- Heavy checks agent sessions run, such as pnpm test, tsc, and cargo build, now wait for a host-wide check slot; a waiting session sees why, a wait that gives up runs nothing and says so, and lervo host check-slots status shows the queue.
- Lervo no longer talks to a Hub (ADR-0694): a Node runs locally and ignores old Hub settings with a warning, lervo workstream sync and reconcile are removed, and old Hub settings on the Mac are reported, never read.
- lervo work done and return say to run git fetch when --branch names a branch whose remote copy is older than the commit.
- Let a waiting knowledge resident reuse its repository observation across cycles instead of scanning the unchanged repository on every wake.
- One knowledge registry file Lervo cannot read safely, such as a concept over its bound or a link, now holds only its own document's move or record and is named in reports, and CAS retention no longer stops at installs and builds that verification leaves in the store view
- Owner-rule intake grounds the owner's quoted words instead of the agent's report of them, restates them once more when the check refuses, and keeps the check's reasons with a refusal.
- Owner-turn capture keeps a rule an earlier message of an exchange states when the last message states none, such as a question or a status check.
- Owner-turn capture tells the first assessment which agent a message reached, and the agent instruction check reads every owner message of the work record.
- Publishing the host terminal runtime keeps every runtime directory when the pointer it reads back names a directory that is gone.
- Read the work ledger incrementally across hook handles, so a tool call no longer refolds the whole ledger and the context server no longer exits on the abandoned read.
- Refuse an agent's gh pr merge into the checkout's repository between a CLI release merge and its tag, and record each refusal as gh_pr_merge_release_held attention.
- Remove knowledge publication: lervo knowledge convergence owner publish, the knowledge-outputs pull request, its merge and release holds, and the release wake. The base branch follows its remote copy after each resident cycle.
- Start a kept work ledger read over when the store at its place was recreated, so a new store's events never fold onto an old ledger.
