# ADR-0748: Hold a turn that merged while its record has no result commit

Status: `superseded`
Decision date: 2026-12-07
Superseded by: [ADR-0789](0789-land-a-record-by-the-heads-its-agent-pushed.md) (a record lands by the heads its agent pushed, whichever way the merge happened; this hold and its code are removed)
Amends: [ADR-0737](0737-judge-work-records-by-what-they-wait-for.md) (section 4, landing)
Related: [ADR-0731](0731-name-the-record-behind-every-next-step-at-turn-end.md) (the turn-end hold), [ADR-0738](../../knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (reading a turn's tool calls), [ADR-0700](0700-call-agents-only-when-work-changes.md) (Lervo calls no forge), [what a record waits for](../../../specifications/knowledge/work-records/observed-waits.md), [next steps](../../../specifications/knowledge/work-records/next-steps.md), pli_dd0467c9

## Context

ADR-0737 section 4 closes a result, or calls its agent, when the result's commit lands on the default branch. A result without a commit never does. On 2026-12-07 four records stayed open after their pull requests merged:

- pli_4a504f6d (#1354) and pli_502e7fa1 (#1346): the worker merged its own pull request and gave no result.
- pli_f04ac257 (#1353) and pli_7e2254ad (#1358): the merge named the record in its text, and no result named the merge commit.

Each record kept `result: null` or a result with `commit: null`. Nothing in Lervo noticed that the work had landed, so each one waited until a person closed it by hand.

Lervo calls no forge (ADR-0700). It cannot read a pull request's body or ask whether a merge went through. The turn's own tool calls are readable: the provider adapter already classifies a `gh pr merge` call as a merge action for the turn judgment (ADR-0738). The tool's output is never read.

## Decision

### The first `Stop` holds a turn that merged once

The first `Stop` holds the turn once when all of these hold:

- the session's launch record names an agent of a conversation;
- the provider's adapter reads turns, and the turn's stretch of the transcript, from where its prompt was recorded, can be read;
- the turn ran a merge, as the adapter classifies its tool calls;
- an open record the agent holds, that is not a review, has no result commit, and is either the record of the last call the session took, or named in the turn's text by its ID, whole or cut to at least eight hex digits.

The turn's text is its messages and its tool calls' inputs. A record ID that appears only in a tool's output names nothing.

The reason names the merges and the records. It asks the agent, when the merge landed the record's work, to fetch the default branch and give the merge commit: `lervo work done <item-id> --commit <merge commit> --branch main`, once the record's done-when is met. When the done-when asks for more, such as an install, the agent gives the commit with the result when the rest is done. When the merge was refused or landed other work, the agent ends.

The hold is joined with every other turn-end check's reason, and the second `Stop` lets the turn end, as with ADR-0731.

### Who answers

The agent saw the merge and knows its commit. A holder that already took a result without a commit, such as a product owner who merged the worker's pull request, is asked too, because it holds that record now. `lervo work done` from the holder takes the result with the commit.

### When the check cannot finish

A check that does not finish within 3 seconds, or cannot read the launch records or the ledger, gives a reason that says so, `merge_result_deadline`, `merge_result_unreadable`, or `session_agent_unreadable`. It is never passed as checked (rule_71ba2fb3).

A provider whose turns Lervo cannot read, and a turn whose stretch of the transcript cannot be read, are not asked. That is the same limit the turn judgment has.

### New state

None. The check reads the launch records, the open-turn marker, the transcript, and the work ledger. It writes no event.

## Rejected alternatives

- **Recording the merge commit automatically.** Lervo cannot see the merge commit without the forge or a fetch, and the tool's output may be a refusal. A commit Lervo guessed would close a record whose work did not land.
- **Reading the forge for merged pull requests.** ADR-0700 keeps Lervo off the forge, and a pull request names a record only in free text.
- **Holding every turn that leaves a record without a commit.** Most records without a result are still being worked. The merge is what says the work may have landed.
- **Holding until the commit is given.** Every turn-end check holds once. A refused merge, or a merge of other work, must be able to end.

## Consequences

- **A turn that merges its record's pull request** without giving the commit costs one more round, usually one `lervo work done` call.
- **A refused merge is asked too.** The agent reads the refusal and ends.
- **A merge by an agent that holds no such record** is not asked. A record given to someone else and merged by another agent still needs its holder to give the commit.
- **An ID mentioned in passing** can name a record the merge did not land. The agent ends, and the turn is held only once.
- **ADR-0737 section 4 can fire for merges agents run.** Once the result names the commit, the owner-held result closes as `landed` and an agent-held result calls its agent once.

## Verification

- **Tests.**
  - `packages/repository-knowledge/test/work-record-merged.test.ts` replays the four cases. A turn for its own record that names none, as for #1354 and #1346, finds that record. A turn that names records whole or cut to eight hex digits, as for #1353 and #1358, finds them, and seven hex digits name nothing. A result with a commit, a dropped record, a review, and a record another agent holds are left out. A holder with a result that has no commit is found.
  - `apps/cli/test/merge-result-stop.test.ts` holds the turn that merged #1353 for its record with no result, lets it end once the result names the commit, asks nothing of a turn with no merge, an unreadable turn, a session with no agent, or no ledger, and gives `session_agent_unreadable`, `merge_result_unreadable`, and `merge_result_deadline` as unchecked reasons. Through the Claude adapter's real reading, `gh pr merge 1358 --merge` is a merge of #1358, a record ID in the turn's message is read, and one in the tool's output is not.
- **After install.** The next merges agents run end with a result commit, and ADR-0737 section 4 closes or calls those records without a hand close.
